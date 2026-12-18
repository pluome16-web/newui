import 'server-only';

// Payment provider abstraction. The platform talks to this interface only;
// swap the adapter (Stripe / crypto PSP / bank) without touching the cashier.

export interface CreateDepositArgs {
  tenantId: string;
  userId: string;
  currency: string;
  amount: bigint; // minor units
  returnUrl?: string;
}

export interface CreateDepositResult {
  externalId: string;
  // For hosted checkout providers, redirect the user here. Mock returns null
  // and the deposit is auto-completed for sandbox testing.
  redirectUrl: string | null;
  status: 'PENDING' | 'COMPLETED';
}

export interface PaymentProvider {
  name: string;
  createDeposit(args: CreateDepositArgs): Promise<CreateDepositResult>;
  verifyWebhook(rawBody: string, signature: string): boolean;
}

// Mock/sandbox adapter: completes deposits immediately so the full money flow
// can be exercised end-to-end without real funds.
class MockPaymentProvider implements PaymentProvider {
  name = 'mock';
  async createDeposit(args: CreateDepositArgs): Promise<CreateDepositResult> {
    return {
      externalId: `mock_${args.userId}_${args.amount.toString()}_${Math.floor(Math.random() * 1e9)}`,
      redirectUrl: null,
      status: 'COMPLETED',
    };
  }
  verifyWebhook(_rawBody: string, signature: string): boolean {
    return signature === (process.env.PAYMENT_WEBHOOK_SECRET || 'mock-webhook-secret');
  }
}

export function getPaymentProvider(): PaymentProvider {
  switch (process.env.PAYMENT_PROVIDER) {
    // case 'stripe': return new StripeProvider();
    // case 'crypto': return new CryptoPSPProvider();
    default:
      return new MockPaymentProvider();
  }
}
