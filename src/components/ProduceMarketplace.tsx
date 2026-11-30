import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  MapPin,
  Package,
  PlusCircle,
  Search,
  ShoppingBag,
  Sprout,
  Truck,
} from 'lucide-react';
import type {
  ExchangeRateQuote,
  MarketplaceOrder,
  ProduceCategory,
  ProduceListing,
  ProduceOrderStatus,
  UserRole,
} from '../types/farmfund';
import { DEFAULT_NGN_PER_BTC_FALLBACK, ngnToSatsWithQuote, satsToBtcString } from '../utils/bitcoinLogic';
import { apiJson } from '../utils/apiClient';
import maizeImg from '../assets/images/produce_maize_harvest_1796058117082.jpg';
import cassavaImg from '../assets/images/produce_cassava_tubers_1796058117773.jpg';

const PRODUCE_CATEGORIES: ('All' | ProduceCategory)[] = [
  'All',
  'Grains & Cereals',
  'Tubers & Roots',
  'Vegetables & Fruits',
  'Livestock & Poultry',
  'Processed Farm Goods',
  'Legumes & Oilseeds',
];

interface ProduceMarketplaceProps {
  userId: string;
  role: UserRole;
  listings: ProduceListing[];
  orders: MarketplaceOrder[];
  onRefresh: () => Promise<void> | void;
}

export const ProduceMarketplace: React.FC<ProduceMarketplaceProps> = ({
  userId,
  role,
  listings,
  orders,
  onRefresh,
}) => {
  const isFarmer = role === 'Farmer';
  const isAdmin = role === 'Admin';
  const [viewMode, setViewMode] = useState<'Browse Produce' | 'My Orders' | 'Farmer Sell Produce'>(
    'Browse Produce'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | ProduceCategory>('All');
  const [quote, setQuote] = useState<ExchangeRateQuote>({
    quoteId: 'mkt_init',
    baseCurrency: 'BTC',
    quoteCurrency: 'NGN',
    ngnPerBtc: DEFAULT_NGN_PER_BTC_FALLBACK,
    source: 'Live Reference',
    quotedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });

  // Farmer listing creator state
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ProduceCategory>('Grains & Cereals');
  const [unitLabel, setUnitLabel] = useState('100kg Bag');
  const [availableQuantity, setAvailableQuantity] = useState('20');
  const [priceNgn, setPriceNgn] = useState('68000');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [photoPreset, setPhotoPreset] = useState<'maize' | 'cassava'>('maize');

  // Checkout Modal State
  const [checkoutListing, setCheckoutListing] = useState<ProduceListing | null>(null);
  const [orderQty, setOrderQty] = useState(1);
  const [deliveryMethod, setDeliveryMethod] = useState<'Farm Collection' | 'Local Delivery'>('Farm Collection');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [activeOrderInvoice, setActiveOrderInvoice] = useState<{
    order: MarketplaceOrder;
    bip21Uri: string;
    recipientBitcoinAddress: string;
    qrUrl: string;
  } | null>(null);
  const [txHashVerifyInput, setTxHashVerifyInput] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    void apiJson<{ quote: ExchangeRateQuote }>('/api/bitcoin/rate/ngn')
      .then((res) => setQuote(res.quote))
      .catch(() => {});
  }, []);

  const filteredListings = useMemo(
    () =>
      listings.filter((l) => {
        if (!l.isAvailable && l.farmerId !== userId && !isAdmin) return false;
        if (categoryFilter !== 'All' && l.category !== categoryFilter) return false;
        const q = searchTerm.trim().toLowerCase();
        if (
          q &&
          !l.title.toLowerCase().includes(q) &&
          !l.location.toLowerCase().includes(q) &&
          !l.farmerName.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      }),
    [listings, categoryFilter, searchTerm, userId, isAdmin]
  );

  const handleCreateListing = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      await apiJson('/api/marketplace/listings', {
        method: 'POST',
        body: JSON.stringify({
          title,
          category,
          unitLabel,
          availableQuantity: Number(availableQuantity),
          priceNgn: Number(priceNgn),
          location,
          description,
          photographs: [photoPreset === 'maize' ? maizeImg : cassavaImg],
        }),
      });
      setTitle('');
      setDescription('');
      setSuccessMsg('Produce listing published to the FarmFund Bitcoin Marketplace.');
      await onRefresh();
      setViewMode('Browse Produce');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create listing.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAvailability = async (l: ProduceListing) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiJson(`/api/marketplace/listings/${encodeURIComponent(l.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: !l.isAvailable }),
      });
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update listing.');
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutListing) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await apiJson<{
        order: MarketplaceOrder;
        bip21Uri: string;
        recipientBitcoinAddress: string;
        quote: ExchangeRateQuote;
      }>('/api/marketplace/orders', {
        method: 'POST',
        body: JSON.stringify({
          listingId: checkoutListing.id,
          quantity: orderQty,
          paymentMethod: 'onchain',
          deliveryMethod,
          deliveryAddress,
          quoteId: quote.quoteId,
        }),
      });
      const qrUrl = await QRCode.toDataURL(res.bip21Uri, {
        width: 220,
        margin: 1,
        color: { dark: '#116B32', light: '#FFFFFF' },
      });
      setActiveOrderInvoice({
        order: res.order,
        bip21Uri: res.bip21Uri,
        recipientBitcoinAddress: res.recipientBitcoinAddress,
        qrUrl,
      });
      setCheckoutListing(null);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not place produce order.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOrderPayment = async (orderId: string) => {
    const txHash = (txHashVerifyInput[orderId] || '').trim();
    if (!txHash) {
      setErrorMsg('Enter the 64-character Bitcoin txid broadcast from your wallet.');
      return;
    }
    setErrorMsg(null);
    setBusy(true);
    try {
      await apiJson(`/api/marketplace/orders/${encodeURIComponent(orderId)}/verify-payment`, {
        method: 'POST',
        body: JSON.stringify({ txHash }),
      });
      setSuccessMsg('Esplora verified your Bitcoin transaction against the order.');
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransitionOrder = async (orderId: string, nextStatus: ProduceOrderStatus) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await apiJson(`/api/marketplace/orders/${encodeURIComponent(orderId)}/transition`, {
        method: 'POST',
        body: JSON.stringify({ nextStatus }),
      });
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Order transition blocked.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#E2EAE0] bg-white p-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#159B42]">
            <ShoppingBag className="h-4 w-4" /> Agricultural Produce Marketplace (Bitcoin / Lightning)
          </div>
          <h2 className="mt-1 text-xl font-bold text-[#142218]">
            Farmgate Produce Direct from Farmers
          </h2>
          <p className="mt-0.5 text-xs text-[#4A5D4E] tabular-nums">
            Live conversion @ 1 BTC = ₦{quote.ngnPerBtc.toLocaleString('en-NG')} · Esplora-verified settlement before fulfilment
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setViewMode('Browse Produce')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
              viewMode === 'Browse Produce'
                ? 'bg-[#159B42] text-white'
                : 'bg-[#F5F8F3] text-[#314436]'
            }`}
          >
            Browse Produce ({filteredListings.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('My Orders')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
              viewMode === 'My Orders'
                ? 'bg-[#159B42] text-white'
                : 'bg-[#F5F8F3] text-[#314436]'
            }`}
          >
            Orders ({orders.length})
          </button>
          {isFarmer && (
            <button
              type="button"
              onClick={() => setViewMode('Farmer Sell Produce')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                viewMode === 'Farmer Sell Produce'
                  ? 'bg-[#159B42] text-white'
                  : 'bg-[#F5F8F3] text-[#116B32]'
              }`}
            >
              <PlusCircle className="h-3.5 w-3.5" /> Sell Harvest Produce
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-[#BBE5C8] bg-[#F2FBF5] px-4 py-2.5 text-xs font-semibold text-[#116B32]">
          {successMsg}
        </div>
      )}

      {/* VIEW 1: BROWSE PRODUCE */}
      {viewMode === 'Browse Produce' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E2EAE0] bg-white p-3.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#5C7060]" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search maize, cassava, location, or farmer name..."
                className="w-full rounded-lg border border-[#CBD8C9] bg-[#F5F8F3] py-2 pl-9 pr-3 text-xs"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'All' | ProduceCategory)}
              className="rounded-lg border border-[#CBD8C9] bg-white px-3 py-2 text-xs font-medium"
            >
              {PRODUCE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {filteredListings.length === 0 ? (
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-10 text-center text-xs text-[#4A5D4E]">
              <Sprout className="mx-auto mb-2 h-8 w-8 text-[#159B42]" />
              <div className="font-bold text-[#142218]">No produce listings published yet</div>
              <p className="mt-1">
                Verified farmers can list fresh harvests under &quot;Sell Harvest Produce&quot; for instant Bitcoin or Lightning settlement.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredListings.map((item) => {
                const conv = ngnToSatsWithQuote(item.priceNgn, quote);
                const imgSrc =
                  item.photographs?.[0] ||
                  (item.category === 'Tubers & Roots' ? cassavaImg : maizeImg);
                return (
                  <div
                    key={item.id}
                    className="flex flex-col overflow-hidden rounded-xl border border-[#E2EAE0] bg-white"
                  >
                    <img src={imgSrc} alt={item.title} className="h-44 w-full object-cover" />
                    <div className="flex flex-1 flex-col p-4">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#159B42]">
                        {item.category}
                      </div>
                      <h3 className="mt-0.5 text-base font-bold text-[#142218]">{item.title}</h3>
                      <div className="mt-1 flex items-center gap-1 text-xs text-[#5C7060]">
                        <MapPin className="h-3.5 w-3.5" /> {item.location} · {item.farmName}
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs text-[#4A5D4E]">{item.description}</p>

                      <div className="mt-auto pt-4">
                        <div className="flex items-baseline justify-between border-t border-[#E2EAE0] pt-3 tabular-nums">
                          <div>
                            <div className="text-sm font-bold text-[#116B32]">
                              {conv.sats.toLocaleString('en-US')} sats / {item.unitLabel}
                            </div>
                            <div className="text-[11px] text-[#5C7060]">
                              Est. ₦{item.priceNgn.toLocaleString('en-NG')} ({satsToBtcString(conv.sats)} BTC)
                            </div>
                          </div>
                          <span className="text-xs font-semibold text-[#314436]">
                            Stock: {item.availableQuantity}
                          </span>
                        </div>

                        {item.farmerId === userId ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleAvailability(item)}
                            className="mt-3 w-full rounded-lg border border-[#159B42] px-3 py-2 text-xs font-semibold text-[#116B32]"
                          >
                            {item.isAvailable ? 'Mark Temporarily Unavailable' : 'Mark Available'}
                          </button>
                        ) : !isAdmin ? (
                          <button
                            type="button"
                            disabled={!item.isAvailable || item.availableQuantity <= 0}
                            onClick={() => {
                              setCheckoutListing(item);
                              setOrderQty(1);
                            }}
                            className="mt-3 w-full rounded-lg bg-[#159B42] px-3 py-2 text-xs font-bold text-white hover:bg-[#116B32] disabled:opacity-50"
                          >
                            Order with Bitcoin
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* VIEW 2: FARMER SELL PRODUCE */}
      {viewMode === 'Farmer Sell Produce' && isFarmer && (
        <form
          onSubmit={(e) => void handleCreateListing(e)}
          className="space-y-4 rounded-xl border border-[#E2EAE0] bg-white p-5"
        >
          <h3 className="text-sm font-bold text-[#142218]">Publish Harvest Produce for Bitcoin Buyers</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Produce title (e.g. Yellow Maize — Fresh Iseyin Harvest)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as ProduceCategory)}
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
            >
              {PRODUCE_CATEGORIES.filter((c) => c !== 'All').map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              required
              value={unitLabel}
              onChange={(e) => setUnitLabel(e.target.value)}
              placeholder="Unit (e.g. 100kg Bag, Basket, Crate)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
            />
            <input
              type="number"
              min={1}
              required
              value={availableQuantity}
              onChange={(e) => setAvailableQuantity(e.target.value)}
              placeholder="Available stock quantity"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="number"
              min={100}
              required
              value={priceNgn}
              onChange={(e) => setPriceNgn(e.target.value)}
              placeholder="Price per unit (₦ NGN reference)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Farm / Pickup location (optional)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-[#314436]">Photo Preset:</span>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={photoPreset === 'maize'}
                onChange={() => setPhotoPreset('maize')}
              />
              Maize Grain Sack
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={photoPreset === 'cassava'}
                onChange={() => setPhotoPreset('cassava')}
              />
              Cassava Tubers Harvest
            </label>
          </div>

          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Harvest date, moisture quality, packaging, and collection details..."
            className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
          />

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-[#159B42] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#116B32]"
          >
            {busy ? 'Publishing...' : 'Publish Produce Listing'}
          </button>
        </form>
      )}

      {/* VIEW 3: MY ORDERS (11-STATE TRACKING & VERIFICATION) */}
      {viewMode === 'My Orders' && (
        <div className="space-y-3">
          {orders.length === 0 ? (
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-8 text-center text-xs text-[#4A5D4E]">
              No marketplace produce orders yet.
            </div>
          ) : (
            orders.map((ord) => (
              <div key={ord.orderId} className="rounded-xl border border-[#E2EAE0] bg-white p-4 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="font-bold text-[#142218]">
                      Order #{ord.orderId.slice(-8)} · {ord.produceItems[0]?.title} ({ord.produceItems[0]?.quantity} × {ord.produceItems[0]?.unitLabel})
                    </div>
                    <div className="mt-1 text-[#4A5D4E]">
                      Buyer: {ord.buyerName} · Farmer: {ord.farmerName} ({ord.farmerLocation}) · {ord.deliveryMethod}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-bold text-[#116B32]">
                      {ord.totalSats.toLocaleString('en-US')} sats (₦{ord.totalNgnReference.toLocaleString('en-NG')})
                    </div>
                    <div className="mt-0.5 font-semibold text-[#314436]">
                      Status: {ord.deliveryStatus} · Payment: {ord.paymentStatus}
                    </div>
                  </div>
                </div>

                {ord.paymentStatus === 'Pending Payment' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3">
                    <input
                      type="text"
                      value={txHashVerifyInput[ord.orderId] || ''}
                      onChange={(e) =>
                        setTxHashVerifyInput((p) => ({ ...p, [ord.orderId]: e.target.value }))
                      }
                      placeholder="Paste 64-hex Bitcoin txid to verify on Esplora"
                      className="flex-1 rounded-lg border border-[#CBD8C9] bg-white px-3 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyOrderPayment(ord.orderId)}
                      className="rounded-lg bg-[#159B42] px-3 py-1.5 font-bold text-white hover:bg-[#116B32]"
                    >
                      Verify Bitcoin Payment
                    </button>
                  </div>
                )}

                {ord.paymentStatus === 'Payment Confirmed' && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {ord.farmerId === userId && ord.deliveryStatus === 'Payment Confirmed' && (
                      <button
                        type="button"
                        onClick={() => void handleTransitionOrder(ord.orderId, 'Processing')}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#159B42] px-3 py-1.5 font-semibold text-[#116B32]"
                      >
                        <Package className="h-3.5 w-3.5" /> Start Processing
                      </button>
                    )}
                    {ord.farmerId === userId && ord.deliveryStatus === 'Processing' && (
                      <button
                        type="button"
                        onClick={() => void handleTransitionOrder(ord.orderId, 'Ready for Collection')}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#159B42] px-3 py-1.5 font-semibold text-[#116B32]"
                      >
                        Ready for Collection
                      </button>
                    )}
                    {ord.farmerId === userId &&
                      (ord.deliveryStatus === 'Processing' || ord.deliveryStatus === 'Ready for Collection') && (
                        <button
                          type="button"
                          onClick={() => void handleTransitionOrder(ord.orderId, 'Shipped')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#159B42] px-3 py-1.5 font-semibold text-[#116B32]"
                        >
                          <Truck className="h-3.5 w-3.5" /> Mark Shipped
                        </button>
                      )}
                    {ord.buyerId === userId &&
                      (ord.deliveryStatus === 'Ready for Collection' || ord.deliveryStatus === 'Shipped') && (
                        <button
                          type="button"
                          onClick={() => void handleTransitionOrder(ord.orderId, 'Delivered')}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#159B42] px-3 py-1.5 font-bold text-white"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Confirm Delivered
                        </button>
                      )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* CHECKOUT MODAL */}
      {checkoutListing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => void handlePlaceOrder(e)}
            className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold text-[#142218]">Order {checkoutListing.title}</h3>
            <p className="mt-1 text-xs text-[#4A5D4E]">
              Farmer: {checkoutListing.farmerName} · Unit Price: ₦{checkoutListing.priceNgn.toLocaleString('en-NG')}
            </p>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="font-semibold text-[#314436]">Quantity ({checkoutListing.unitLabel})</label>
                <input
                  type="number"
                  min={1}
                  max={checkoutListing.availableQuantity}
                  value={orderQty}
                  onChange={(e) => setOrderQty(Math.max(1, Number(e.target.value) || 1))}
                  className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 tabular-nums"
                />
              </div>
              <div>
                <label className="font-semibold text-[#314436]">Fulfilment Method</label>
                <select
                  value={deliveryMethod}
                  onChange={(e) =>
                    setDeliveryMethod(e.target.value as 'Farm Collection' | 'Local Delivery')
                  }
                  className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2"
                >
                  <option value="Farm Collection">Farm Collection</option>
                  <option value="Local Delivery">Local Delivery</option>
                </select>
              </div>
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Collection note or local delivery destination"
                className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2"
              />
              <div className="rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] p-3 font-bold text-[#116B32] tabular-nums">
                Locked Quote Total:{' '}
                {ngnToSatsWithQuote(checkoutListing.priceNgn * orderQty, quote).sats.toLocaleString('en-US')}{' '}
                sats (Est. ₦{(checkoutListing.priceNgn * orderQty).toLocaleString('en-NG')})
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCheckoutListing(null)}
                className="rounded-lg border border-[#CBD8C9] px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-[#159B42] px-4 py-2 text-xs font-bold text-white"
              >
                Generate Bitcoin Order QR
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ACTIVE ORDER BIP21 QR MODAL */}
      {activeOrderInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 text-center shadow-xl">
            <h3 className="text-base font-bold text-[#142218]">Pay Produce Order with Bitcoin</h3>
            <div className="mt-2 text-sm font-bold text-[#116B32] tabular-nums">
              {activeOrderInvoice.order.totalSats.toLocaleString('en-US')} sats (₦
              {activeOrderInvoice.order.totalNgnReference.toLocaleString('en-NG')})
            </div>
            <img
              src={activeOrderInvoice.qrUrl}
              alt="Order BIP21 Payment QR"
              className="mx-auto mt-3 h-48 w-48 rounded-lg border border-[#E2EAE0] p-2"
            />
            <div className="mt-3 break-all rounded bg-[#F5F8F3] p-2 font-mono text-[11px] text-[#314436]">
              {activeOrderInvoice.bip21Uri}
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveOrderInvoice(null);
                setViewMode('My Orders');
              }}
              className="mt-4 w-full rounded-lg bg-[#159B42] px-4 py-2 text-xs font-bold text-white"
            >
              Done — Track Order Verification
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
