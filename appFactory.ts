import express, { type Express } from 'express';
import {
  ensureBitcoinWalletRecord,
  executeAcceptanceFeeBitcoinSettlement,
  registerBitcoinRoutes,
} from './bitcoinService';
import {
  ensureDevUserRecord,
  platformState,
  registerPlatformRoutes,
  savePlatformState,
} from './platformStore';

export function createFarmFundApiApp(): Express {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  // 1. Platform domain routes (Auth, Roles, Agreements, Supervision, Acceptance Fees, Academy, Marketplace, Merchants, Impact)
  registerPlatformRoutes(app, {
    onProvisionUserWallet: ({ userId, role, sponsorType, displayName }) => {
      ensureBitcoinWalletRecord({
        userId,
        role,
        sponsorType,
        displayName,
      });
    },
    onExecuteAcceptanceFeeSettlement: async ({ action, fee }) => {
      return executeAcceptanceFeeBitcoinSettlement({ action, fee });
    },
  });

  // 2. Native Bitcoin & Lightning hybrid routes + Esplora + CoinGecko NGN quotes + Historical Stellar archive
  registerBitcoinRoutes(app, {
    getUserById: (userId) => {
      const u = platformState.users[userId];
      if (!u) return null;
      return {
        id: u.id,
        role: u.role,
        sponsorType: u.sponsorType,
        fullName: u.fullName,
        email: u.email,
      };
    },
    ensureDevUser: (params) => ensureDevUserRecord(params),
    getLockedAcceptanceSatsForUser: (userId) =>
      platformState.acceptanceFees
        .filter((f) => f.obligorId === userId && f.status === 'Locked in Escrow')
        .reduce((sum, f) => sum + (f.feeAmountSats || 0), 0),
    onWebhookConfirmOrderOrMerchant: ({ providerReference, txHash, confirmedAt }) => {
      let dirty = false;
      for (const order of platformState.marketplaceOrders) {
        if (order.paymentReference === providerReference) {
          order.paymentStatus = 'Payment Confirmed';
          order.deliveryStatus = 'Payment Confirmed';
          order.blockchainTransactionHash = txHash;
          order.confirmedAt = confirmedAt;
          order.updatedAt = confirmedAt;
          dirty = true;
        }
      }
      for (const req of platformState.merchantPaymentRequests) {
        if (req.paymentReference === providerReference) {
          req.verifiedByBackend = true;
          req.paymentStatus = 'Payment Confirmed';
          req.blockchainTransactionHash = txHash;
          req.confirmedAt = confirmedAt;
          dirty = true;
        }
      }
      if (dirty) savePlatformState();
    },
  });

  return app;
}
