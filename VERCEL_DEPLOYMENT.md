# Deploying FarmFund on Vercel

This repository is pre-configured for Vercel (`vercel.json` + `/api/index.ts` + Vite `dist/`).

## 1. Fix "Domain Blocked" / "Firebase Blocked" for Google Sign-In & Gmail

When deploying to a new Vercel domain (for example `https://your-app.vercel.app` or a custom domain), Google & Firebase block sign-in popups by default until the hostname is allowlisted in two places:

### A. Firebase Authentication Authorized Domains
1. Open **Firebase Console** for project **`yarling-pottery-czbz0`**.
2. Go to **Authentication → Settings → Authorized domains → Add domain**.
3. Add your exact Vercel production domain (`your-app.vercel.app`) and any custom domain (`app.yourdomain.com`).

### B. Google Cloud OAuth 2.0 Client Origins
1. Open **Google Cloud Console → APIs & Services → Credentials** for project **`yarling-pottery-czbz0`**.
2. Edit OAuth 2.0 Client ID **`1094422905369-ntghn2pjb8knb1jl8lb3nsooklnj190p.apps.googleusercontent.com`**.
3. Under **Authorized JavaScript origins**, add:
   - `https://your-app.vercel.app`
   - Any custom domain you attach in Vercel.
4. Under **Authorized redirect URIs**, verify that:
   - `https://yarling-pottery-czbz0.firebaseapp.com/__/auth/handler`
   is listed.
5. Under **OAuth consent screen**, ensure either your app is **Published** or your Gmail accounts are listed under **Test users**.

## 2. Recommended Vercel Environment Variables

Set these in **Vercel → Project Settings → Environment Variables**:

- `FARMFUND_ADMIN_PASSWORD` (e.g. `1234567890` or your production Admin password)
- `FARMFUND_DEV_INITIAL_PASSWORD`
- `AUTH_SESSION_SECRET` (random 32+ character string)
- `BITCOIN_CUSTODY_MASTER_KEY` / `BITCOIN_VAULT_SECRET` (random 32+ character string)
- `BITCOIN_NETWORK` (`testnet` or `mainnet`)

Firebase client config (`firebase-applet-config.json` for project `yarling-pottery-czbz0` and Firestore database `ai-studio-80d1c3f0-11ec-4bbc-b2e1-edce4beda9e0`) is bundled automatically at build time — you do **not** need to set `VITE_FIREBASE_*` environment variables in Vercel (and should remove any legacy `VITE_FIREBASE_*` secrets pointing to older unconfigured projects).
