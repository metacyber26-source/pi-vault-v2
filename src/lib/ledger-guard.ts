import { z } from 'zod';

export const SUPPORTED_ASSETS = ['PI', 'TEST_PI', 'USDC', 'USDT'] as const;
export type SupportedAsset = (typeof SUPPORTED_ASSETS)[number];

export const approvePaymentSchema = z.object({
  paymentId: z.string().min(4).max(128),
  piUid: z.string().min(2).max(128),
  username: z.string().min(1).max(64).default('pi_user'),
  network: z.enum(['testnet', 'mainnet']),
  symbol: z.enum(SUPPORTED_ASSETS).default('PI'),
  amount: z.number().positive().max(1_000_000),
  minAcceptableRate: z.number().min(0).default(0),
  currentRate: z.number().min(0).default(0),
  idempotencyKey: z.string().min(8).max(128),
});

export const completePaymentSchema = z.object({
  paymentId: z.string().min(4).max(128),
  txid: z.string().min(4).max(256),
  network: z.enum(['testnet', 'mainnet']),
});

export function isRateSafe(currentRate: number, minAcceptableRate: number): boolean {
  if (minAcceptableRate <= 0) return true;
  return currentRate >= minAcceptableRate;
}
