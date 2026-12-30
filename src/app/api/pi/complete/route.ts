import { NextRequest, NextResponse } from 'next/server';
import { sql } from '../../../../lib/db';
import { completePaymentSchema } from '../../../../lib/ledger-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PI_API_BASE = 'https://api.minepi.com/v2/payments';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postPiWithRetry(url: string, apiKey: string, body: unknown): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Key ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        return response;
      }

      lastError = new Error(`Upstream status ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    if (attempt < MAX_RETRIES) {
      await sleep(250 * (attempt + 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Upstream request failed');
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json().catch(() => null);
    const parsed = completePaymentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const { paymentId, txid, network } = parsed.data;
    const normalizedTxid = txid.trim();
    if (!normalizedTxid) {
      return NextResponse.json({ error: 'Invalid txid' }, { status: 400 });
    }

    const apiKey = process.env.PI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json({ error: 'Server Pi key missing' }, { status: 500 });
    }

    const intents = await sql`
      SELECT id, user_id, symbol, amount, status
      FROM payment_intents
      WHERE pi_payment_id = ${paymentId} AND network = ${network}
      LIMIT 1
    `;

    if (intents.length === 0) {
      return NextResponse.json({ error: 'Payment intent not found' }, { status: 404 });
    }

    const intent = intents[0];
    if (String(intent.status) === 'completed') {
      return NextResponse.json({ completed: true, idempotent: true });
    }

    const piRes = await postPiWithRetry(
      `${PI_API_BASE}/${encodeURIComponent(paymentId)}/complete`,
      apiKey,
      { txid: normalizedTxid }
    );

    if (!piRes.ok) {
      const detail = await piRes.text().catch(() => '');
      return NextResponse.json(
        { error: 'Pi complete failed', detail: detail.slice(0, 200) },
        { status: 502 }
      );
    }

    const updated = await sql`
      UPDATE payment_intents
      SET status = 'completed', txid = ${normalizedTxid}, updated_at = NOW()
      WHERE id = ${intent.id} AND status <> 'completed'
      RETURNING id
    `;

    if (updated.length > 0) {
      await sql`
        INSERT INTO asset_balances (user_id, network, symbol, available_amount)
        VALUES (${intent.user_id}, ${network}, ${intent.symbol}, ${intent.amount})
        ON CONFLICT (user_id, network, symbol) DO UPDATE
        SET available_amount = asset_balances.available_amount + EXCLUDED.available_amount,
            updated_at = NOW()
      `;

      await sql`
        INSERT INTO ledger_entries (user_id, network, symbol, entry_type, delta_amount, reference_id)
        VALUES (${intent.user_id}, ${network}, ${intent.symbol}, 'deposit', ${intent.amount}, ${paymentId})
      `;
    }

    return NextResponse.json({ completed: true });
  } catch {
    return NextResponse.json({ error: 'Completion error' }, { status: 500 });
  }
}
