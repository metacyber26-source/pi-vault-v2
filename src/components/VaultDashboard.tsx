'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PiNetwork, PiPaymentDTO } from '@/lib/pi-types';
import { SUPPORTED_ASSETS, type SupportedAsset } from '@/lib/ledger-guard';

interface BalanceRow {
  symbol: string;
  available_amount: string;
  reserved_amount: string;
  avg_cost_basis: string;
}

export function VaultDashboard() {
  const [network, setNetwork] = useState<PiNetwork>('testnet');
  const [user, setUser] = useState<{ uid: string; username: string } | null>(null);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [symbol, setSymbol] = useState<SupportedAsset>('PI');
  const [amount, setAmount] = useState('1');
  const [minRate, setMinRate] = useState('0');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const refreshPortfolio = useCallback(async (uid: string, net: PiNetwork) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch(
        `/api/portfolio?piUid=${encodeURIComponent(uid)}&network=${net}`,
        { signal: controller.signal, cache: 'no-store' }
      );
      if (!res.ok) return;
      const data = await res.json();
      setBalances(Array.isArray(data.balances) ? data.balances : []);
    } catch {
      // Ignore aborted requests
    }
  }, []);

  const handleIncompletePayment = useCallback(
    async (payment: PiPaymentDTO) => {
      if (!payment.transaction?.txid) return;
      await fetch('/api/pi/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentId: payment.identifier,
          txid: payment.transaction.txid,
          network,
        }),
      });
      if (user) {
        await refreshPortfolio(user.uid, network);
      }
    },
    [network, refreshPortfolio, user]
  );

  const handleSignIn = useCallback(async () => {
    if (!window.Pi) {
      setStatusMsg('Buka aplikasi ini di dalam Pi Browser.');
      return;
    }
    setBusy(true);
    setStatusMsg('');
    try {
      window.Pi.init({ version: '2.0', sandbox: network === 'testnet' });
      const auth = await window.Pi.authenticate(
        ['username', 'payments'],
        handleIncompletePayment
      );
      setUser(auth.user);
      await refreshPortfolio(auth.user.uid, network);
    } catch {
      setStatusMsg('Autentikasi gagal. Coba lagi.');
    } finally {
      setBusy(false);
    }
  }, [handleIncompletePayment, network, refreshPortfolio]);

  useEffect(() => {
    if (!user) return;
    refreshPortfolio(user.uid, network);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshPortfolio(user.uid, network);
      }
    }, 15000);
    return () => {
      window.clearInterval(id);
      abortRef.current?.abort();
    };
  }, [network, refreshPortfolio, user]);

  const handlePay = () => {
    if (!window.Pi || !user) {
      setStatusMsg('Masuk terlebih dahulu.');
      return;
    }
    const parsedAmount = Number(amount);
    const parsedMinRate = Number(minRate);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setStatusMsg('Nominal tidak valid.');
      return;
    }

    const idempotencyKey = `${user.uid}-${network}-${Date.now()}-${crypto.randomUUID()}`;
    setBusy(true);
    setStatusMsg('Memproses transaksi...');

    window.Pi.createPayment(
      {
        amount: parsedAmount,
        memo: `${network.toUpperCase()} ${symbol} vault settlement`,
        metadata: { network, symbol, idempotencyKey },
      },
      {
        onReadyForServerApproval: async (paymentId) => {
          const res = await fetch('/api/pi/approve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              paymentId,
              piUid: user.uid,
              username: user.username,
              network,
              symbol,
              amount: parsedAmount,
              minAcceptableRate: Number.isFinite(parsedMinRate) ? parsedMinRate : 0,
              currentRate: Number.isFinite(parsedMinRate) ? parsedMinRate : 0,
              idempotencyKey,
            }),
          });
          if (!res.ok) {
            setBusy(false);
            setStatusMsg('Transaksi ditahan oleh batas proteksi.');
          }
        },
        onReadyForServerCompletion: async (paymentId, txid) => {
          const res = await fetch('/api/pi/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ paymentId, txid, network }),
          });
          setBusy(false);
          if (res.ok) {
            setStatusMsg('Transaksi selesai.');
            await refreshPortfolio(user.uid, network);
          } else {
            setStatusMsg('Konfirmasi akhir tertunda.');
          }
        },
        onCancel: () => {
          setBusy(false);
          setStatusMsg('Transaksi dibatalkan.');
        },
        onError: () => {
          setBusy(false);
          setStatusMsg('Terjadi kendala pada transaksi.');
        },
      }
    );
  };

  return (
    <main className="mx-auto max-w-md space-y-4 p-4 text-slate-900">
      <header className="flex items-center justify-between rounded-xl border p-3">
        <div>
          <h1 className="text-lg font-semibold">Pi Vault</h1>
          <p className="text-xs text-slate-500">
            {user ? `@${user.username}` : 'Belum masuk'}
          </p>
        </div>
        <select
          aria-label="Network"
          value={network}
          onChange={(e) => setNetwork(e.target.value as PiNetwork)}
          className="rounded-lg border px-2 py-1 text-sm"
        >
          <option value="testnet">Testnet</option>
          <option value="mainnet">Mainnet</option>
        </select>
      </header>

      {!user ? (
        <button
          type="button"
          disabled={busy}
          onClick={handleSignIn}
          className="w-full rounded-xl bg-slate-900 py-3 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Menghubungkan...' : 'Masuk dengan Pi'}
        </button>
      ) : (
        <section className="space-y-3 rounded-xl border p-4">
          <div className="grid grid-cols-2 gap-2">
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value as SupportedAsset)}
              className="rounded-lg border px-3 py-2 text-sm"
            >
              {SUPPORTED_ASSETS.map((asset) => (
                <option key={asset} value={asset}>
                  {asset}
                </option>
              ))}
            </select>
            <input
              type="number"
              min="0.0001"
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Nominal"
              className="rounded-lg border px-3 py-2 text-sm"
            />
          </div>
          <input
            type="number"
            min="0"
            step="any"
            value={minRate}
            onChange={(e) => setMinRate(e.target.value)}
            placeholder="Batas harga minimum (opsional)"
            className="w-full rounded-lg border px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handlePay}
            className="w-full rounded-xl bg-slate-900 py-3 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? 'Memproses...' : 'Eksekusi Pembayaran'}
          </button>
        </section>
      )}

      {statusMsg && (
        <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700">
          {statusMsg}
        </p>
      )}

      <section className="space-y-2 rounded-xl border p-4">
        <h2 className="text-sm font-semibold">Saldo Multi-Aset ({network})</h2>
        {balances.length === 0 ? (
          <p className="text-xs text-slate-500">Belum ada saldo tercatat.</p>
        ) : (
          <ul className="divide-y text-sm">
            {balances.map((row) => (
              <li key={row.symbol} className="flex justify-between py-2">
                <span className="font-medium">{row.symbol}</span>
                <span>{row.available_amount}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
