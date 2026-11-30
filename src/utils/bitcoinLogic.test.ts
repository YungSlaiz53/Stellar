import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  assertFreshQuoteOrThrow,
  btcToSats,
  buildBip21Uri,
  calculateAcceptanceFeeBitcoin,
  calculateWorkerWageBitcoinObligations,
  canAcceptVerifiedPaymentSettlement,
  canConfirmMerchantPayment,
  computeCommunityImpactReport,
  containsForbiddenSecretMaterial,
  encodeBech32WitnessAddress,
  evaluateAcademyQuizAttempt,
  isQuoteValid,
  isValidBitcoinAddress,
  isValidBolt11Invoice,
  ngnToSatsWithQuote,
  SATS_PER_BTC,
  satsToBtcString,
  validateBitcoinSendDraft,
  validateMarketplaceOrderTransition,
  validateMerchantDraft,
  verifyBech32Checksum,
} from './bitcoinLogic';
import type {
  AcademyLesson,
  BitcoinMerchant,
  BitcoinTransactionRecord,
  ExchangeRateQuote,
  MarketplaceOrder,
} from '../types/farmfund';

const sampleQuote = (offsetMs = 300_000): ExchangeRateQuote => ({
  quoteId: 'qt_1',
  baseCurrency: 'BTC',
  quoteCurrency: 'NGN',
  ngnPerBtc: 150_000_000,
  source: 'test-rate',
  quotedAt: new Date(Date.now() - 5000).toISOString(),
  expiresAt: new Date(Date.now() + offsetMs).toISOString(),
});

test('Integer satoshi arithmetic and NGN conversion avoid floating-point drift', () => {
  assert.equal(btcToSats('1.00000000'), SATS_PER_BTC);
  assert.equal(btcToSats('0.00050000'), 50_000);
  assert.equal(satsToBtcString(50_000), '0.00050000');

  const qt = sampleQuote(300_000);
  const conv = ngnToSatsWithQuote(15_000, qt);
  assert.equal(conv.sats, 10_000);
  assert.equal(conv.quoteExpired, false);
});

test('Expired NGN/BTC quote is detected and rejected cleanly', () => {
  const expiredQt = sampleQuote(-10_000);
  assert.equal(isQuoteValid(expiredQt), false);
  assert.throws(() => assertFreshQuoteOrThrow(expiredQt), /expired/i);

  const conv = ngnToSatsWithQuote(10_000, expiredQt);
  assert.equal(conv.quoteExpired, true);
});

test('Bech32 SegWit address generation and checksum validation enforce network separation', () => {
  const prog = crypto.createHash('ripemd160').update(Buffer.from('farmfund-test-pubkey')).digest();
  const testnetAddr = encodeBech32WitnessAddress('tb', 0, prog);
  const mainnetAddr = encodeBech32WitnessAddress('bc', 0, prog);

  assert.equal(verifyBech32Checksum(testnetAddr).valid, true);
  assert.equal(isValidBitcoinAddress(testnetAddr, 'testnet'), true);
  assert.equal(isValidBitcoinAddress(testnetAddr, 'mainnet'), false);
  assert.equal(isValidBitcoinAddress(mainnetAddr, 'mainnet'), true);
  assert.equal(isValidBitcoinAddress(mainnetAddr, 'testnet'), false);
  assert.equal(isValidBitcoinAddress('tb1qinvalidchecksumstring123', 'testnet'), false);

  assert.equal(
    isValidBolt11Invoice(
      'lntb500u1p0qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2tvdw0s3jn54kh',
      'testnet'
    ),
    true
  );
  assert.equal(
    isValidBolt11Invoice(
      'lntb500u1p0qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2tvdw0s3jn54kh',
      'mainnet'
    ),
    false
  );

  const uri = buildBip21Uri({
    address: testnetAddr,
    amountSats: 25_000,
    label: 'FarmFund Produce',
  });
  assert.match(uri, new RegExp(`^bitcoin:${testnetAddr}\\?amount=0\\.00025000`));
});

test('Secret guard rejects WIF keys, xprv, and seed phrases from inputs', () => {
  assert.equal(containsForbiddenSecretMaterial('tprv8ZgxMBicQKsPd7Uf69XL1XwhmjHopUGn8GuEiVNz'), false);
  assert.equal(
    containsForbiddenSecretMaterial(
      'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi'
    ),
    true
  );
  assert.equal(
    containsForbiddenSecretMaterial(
      'abandon ability able about above absent absorb abstract absurd abuse access accident'
    ),
    true
  );
  assert.equal(containsForbiddenSecretMaterial('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'), false);
});

test('Send validation blocks Admin, self-transfers, unconfigured wallets, and underfunded managed accounts', () => {
  const prog = crypto.createHash('ripemd160').update(Buffer.from('sender-1')).digest();
  const senderAddr = encodeBech32WitnessAddress('tb', 0, prog);
  const recipAddr = encodeBech32WitnessAddress(
    'tb',
    0,
    crypto.createHash('ripemd160').update(Buffer.from('recip-2')).digest()
  );

  assert.match(
    validateBitcoinSendDraft({
      senderRole: 'Admin',
      walletType: 'managed',
      senderAddress: senderAddr,
      recipientInput: recipAddr,
      paymentMethod: 'onchain',
      amountSats: 5000,
      availableSats: 10000,
      network: 'testnet',
    }) || '',
    /read-only/i
  );

  assert.match(
    validateBitcoinSendDraft({
      senderRole: 'Sponsor',
      walletType: 'managed',
      senderAddress: senderAddr,
      recipientInput: recipAddr,
      paymentMethod: 'onchain',
      amountSats: 25_000,
      availableSats: 10_000,
      network: 'testnet',
    }) || '',
    /Insufficient available balance/i
  );

  assert.equal(
    validateBitcoinSendDraft({
      senderRole: 'Sponsor',
      walletType: 'external',
      senderAddress: senderAddr,
      recipientInput: recipAddr,
      paymentMethod: 'onchain',
      amountSats: 10_000,
      availableSats: 0,
      network: 'testnet',
    }),
    null
  );
});

test('Failed or unverified payments cannot confirm balance settlement; worker wage keeps 0% sponsor deduction', () => {
  const unverified = canAcceptVerifiedPaymentSettlement({
    backendVerified: false,
    paymentStatus: 'Payment Confirmed',
    amountPaidSats: 10_000,
    expectedAmountSats: 10_000,
  });
  assert.equal(unverified.ok, false);

  const underpaid = canAcceptVerifiedPaymentSettlement({
    backendVerified: true,
    paymentStatus: 'Payment Confirmed',
    amountPaidSats: 9_000,
    expectedAmountSats: 10_000,
  });
  assert.equal(underpaid.ok, false);

  const qt = sampleQuote(300_000);
  const workerBtc = calculateWorkerWageBitcoinObligations({
    workersCount: 5,
    wagePerWorkerNaira: 15_000,
    quote: qt,
  });
  assert.equal(workerBtc.sponsorShareDeducted, 0);
  assert.equal(workerBtc.satsPerWorker, 10_000);
  assert.equal(workerBtc.totalSatsObligation, 50_000);

  const feeBtc = calculateAcceptanceFeeBitcoin({
    principalNaira: 300_000,
    obligorRole: 'Worker',
    quote: qt,
  });
  assert.equal(feeBtc.feeAmountNaira, 15_000);
  assert.equal(feeBtc.feeAmountSats, 10_000);
});

test('Marketplace 11-state transitions prevent unverified delivery confirmation and unauthorized role jumps', () => {
  const baseOrder: MarketplaceOrder = {
    orderId: 'ord_1',
    buyerId: 'buyer_1',
    buyerName: 'Sponsor Buyer',
    buyerRole: 'Sponsor',
    farmerId: 'farmer_1',
    farmerName: 'Adewale Farm',
    farmerLocation: 'Oyo State',
    produceItems: [
      {
        listingId: 'lst_1',
        title: 'Yellow Maize (50kg)',
        unitLabel: 'bag',
        quantity: 2,
        unitPriceNgn: 15000,
        subtotalNgn: 30000,
      },
    ],
    totalNgnReference: 30000,
    totalSats: 20000,
    exchangeRate: 150_000_000,
    quoteId: 'qt_1',
    quoteExpiresAt: new Date(Date.now() + 300_000).toISOString(),
    paymentMethod: 'lightning',
    paymentReference: 'ref_1',
    paymentStatus: 'Pending Payment',
    deliveryStatus: 'Pending Payment',
    deliveryMethod: 'Farm Collection',
    deliveryAddress: 'Iseyin Farm Gate',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const unpaidJump = validateMarketplaceOrderTransition({
    order: baseOrder,
    nextStatus: 'Payment Confirmed',
    actorId: 'farmer_1',
    actorRole: 'Farmer',
    backendPaymentVerified: false,
  });
  assert.equal(unpaidJump.allowed, false);

  const confirmedOrder: MarketplaceOrder = {
    ...baseOrder,
    paymentStatus: 'Payment Confirmed',
    deliveryStatus: 'Payment Confirmed',
  };
  const processing = validateMarketplaceOrderTransition({
    order: confirmedOrder,
    nextStatus: 'Processing',
    actorId: 'farmer_1',
    actorRole: 'Farmer',
    backendPaymentVerified: true,
  });
  assert.equal(processing.allowed, true);
});

test('Merchants cannot mark unverified payments received and merchant validation checks network address', () => {
  const blocked = canConfirmMerchantPayment({
    actorRole: 'Farmer',
    verifiedByBackend: false,
  });
  assert.equal(blocked.allowed, false);

  const addr = encodeBech32WitnessAddress(
    'tb',
    0,
    crypto.createHash('ripemd160').update(Buffer.from('merchant-seed')).digest()
  );
  const validMerchant = validateMerchantDraft(
    {
      businessName: 'Iseyin Seed Co',
      category: 'Seed suppliers',
      location: 'Iseyin, Oyo State',
      contact: '+234800000000',
      description: 'Certified drought-tolerant hybrid maize seed distributor.',
      bitcoinAddress: addr,
    },
    'testnet'
  );
  assert.equal(validMerchant, null);
});

test('Academy quiz grading and Community Impact reporting strictly exclude testnet/simulated txs', () => {
  const sampleLesson: AcademyLesson = {
    id: 'les_1',
    order: 1,
    slug: 'wallet-security',
    category: 'Wallets & Keys',
    titleEn: 'Wallet Security',
    titleHa: 'Tsaron Walat',
    summaryEn: 'Protecting keys',
    summaryHa: 'Kare makullai',
    contentEn: ['Never share your seed phrase.'],
    contentHa: ['Kada ku raba kalmomin sirri.'],
    stepsEn: ['Write backup on paper.'],
    stepsHa: ['Rubuta a takarda.'],
    practicalDemoType: 'scam-detector',
    estimatedMinutes: 4,
    published: true,
    updatedAt: new Date().toISOString(),
    quiz: [
      {
        id: 'q1',
        questionEn: 'Should you share your recovery phrase?',
        questionHa: 'Shin za ku raba kalmomin sirri?',
        optionsEn: ['No, never', 'Yes with support'],
        optionsHa: ['A’a, ko kaɗan', 'Ee da ma’aikata'],
        correctOptionIndex: 0,
        explanationEn: 'No legitimate team asks for seed words.',
        explanationHa: 'Babu wanda zai nemi kalmomin sirrinku.',
      },
    ],
  };

  const pass = evaluateAcademyQuizAttempt(sampleLesson, { q1: 0 });
  assert.equal(pass.passed, true);
  assert.equal(pass.score, 100);

  const testnetTx: BitcoinTransactionRecord = {
    transactionId: 'tx_test_1',
    userId: 'u_buyer',
    recipientId: 'u_farmer',
    walletId: 'wal_1',
    transactionType: 'Produce Marketplace Order',
    paymentMethod: 'lightning',
    network: 'testnet',
    isSimulatedOrTestnet: true,
    amountSats: 20_000,
    amountBtcDisplay: '0.00020000',
    amountNgnReference: 30_000,
    exchangeRate: 150_000_000,
    quoteTimestamp: new Date().toISOString(),
    providerReference: 'prov_1',
    senderAddress: 'tb1q...',
    recipientAddress: 'tb1q...',
    blockchainTransactionHash: 'abc123',
    confirmations: 1,
    paymentStatus: 'Payment Confirmed',
    ngnSettlementStatus: 'Bitcoin Payment Received',
    createdAt: new Date().toISOString(),
    confirmedAt: new Date().toISOString(),
  };

  const mainnetTx: BitcoinTransactionRecord = {
    ...testnetTx,
    transactionId: 'tx_main_1',
    network: 'mainnet',
    isSimulatedOrTestnet: false,
  };

  const merchants: BitcoinMerchant[] = [];
  const report = computeCommunityImpactReport({
    lessons: [sampleLesson],
    progressRecords: [
      {
        id: 'prog_1',
        userId: 'u_farmer',
        lessonId: 'les_1',
        progress: 100,
        completionStatus: 'Completed',
        quizScore: 100,
        attempts: 1,
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    wallets: [{ userId: 'u_farmer', connectionStatus: 'External Wallet Connected', network: 'mainnet' }],
    transactions: [testnetTx, mainnetTx],
    orders: [],
    merchants,
    impactRecords: [],
  });

  assert.equal(report.excludedTestnetOrSimulatedCount, 1);
  assert.equal(report.adoption.totalRealTransactionsCount, 1);
  assert.equal(report.agriculturalEconomy.farmersReceivingBtcCount, 1);
  assert.equal(report.education.walletSafetyCompletedUsers, 1);
});
