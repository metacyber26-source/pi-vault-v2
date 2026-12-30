import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';

export async function GET(req: NextRequest) {
  const piUid = req.nextUrl.searchParams.get('piUid')?.trim();
  const network = req.nextUrl.searchParams.get('network');

  if (!piUid || (network !== 'testnet' && network !== 'mainnet')) {
    return NextResponse.json({ error: 'Invalid query parameters' }, { status: 400 });
  }

  try {
    const users = await sql`
      SELECT id, pi_uid, username FROM users WHERE pi_uid = ${piUid} LIMIT 1
    `;

    if (users.length === 0) {
      return NextResponse.json({ balances: [], recentIntents: [] });
    }

    const userId = users[0].id;

    const balances = await sql`
      SELECT symbol, available_amount, reserved_amount, avg_cost_basis, updated_at
      FROM asset_balances
      WHERE user_id = ${userId} AND network = ${network}
      ORDER BY symbol ASC
    `;

    const recentIntents = await sql`
      SELECT pi_payment_id, symbol, amount, status, txid, created_at
      FROM payment_intents
      WHERE user_id = ${userId} AND network = ${network}
      ORDER BY created_at DESC
      LIMIT 15
    `;

    return NextResponse.json({ balances, recentIntents });
  } catch {
    return NextResponse.json({ error: 'Failed to load portfolio' }, { status: 500 });
  }
}
