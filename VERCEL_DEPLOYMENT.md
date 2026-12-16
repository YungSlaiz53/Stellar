# Deploying FarmFund on Vercel

This repository is pre-configured for Vercel (`vercel.json` + `/api/index.ts` + Vite `dist/`).

## 1. Fix "Domain Blocked" / "Firebase Blocked" for Google Sign-In & Gmail

When deploying to a new Vercel domain (for example `https://your-app.vercel.app` or a custom domain), Google & Firebase block sign-in popups by default until the hostname is allowlisted in two places:

### A. Firebase Console Setup for `farmfund-1e9cb`
1. Open **Firebase Console** for project **`farmfund-1e9cb`**.
2. **Authentication**: Open **Authentication → Get started**, under **Sign-in method** enable **Google** (and **Email/Password** if needed), and under **Settings → Authorized domains** add your Vercel production domain (`your-app.vercel.app`), AI Studio app domain, and any custom domain (`app.yourdomain.com`).
3. **Cloud Firestore**: Open **Firestore Database → Create database** (`(default)`) and confirm `firestore.googleapis.com` is enabled in Google Cloud Console.
4. **Firebase Storage**: Open **Storage → Get started** to initialize `farmfund-1e9cb.firebasestorage.app`.
5. **API Key Restrictions (Google Cloud → APIs & Services → Credentials)**: Ensure your Web API key allows **Identity Toolkit API**, **Cloud Firestore API**, and **Cloud Storage for Firebase API**.

### B. Google Cloud OAuth 2.0 Client Origins
1. Open **Google Cloud Console → APIs & Services → Credentials** for project **`farmfund-1e9cb`**.
2. Edit your Web OAuth 2.0 Client ID.
3. Under **Authorized JavaScript origins**, add:
   - `https://your-app.vercel.app`
   - Any custom domain you attach in Vercel.
4. Under **Authorized redirect URIs**, verify that:
   - `https://farmfund-1e9cb.firebaseapp.com/__/auth/handler`
   is listed.
5. Under **OAuth consent screen**, ensure either your app is **Published** or your Gmail accounts are listed under **Test users**.

## 2. Required Vercel Environment Variables

Set these in **Vercel → Project Settings → Environment Variables**:

- `FARMFUND_ADMIN_PASSWORD_OVERRIDE` (optional override for `Farm Add`; defaults to `1234567890`)
- `FARMFUND_DEV_INITIAL_PASSWORD`
- `AUTH_SESSION_SECRET` (random 32+ character string)
- `BITCOIN_CUSTODY_MASTER_KEY` / `BITCOIN_VAULT_SECRET` (random 32+ character string)
- `BITCOIN_NETWORK` (`testnet` or `mainnet`)
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN` (`farmfund-1e9cb.firebaseapp.com`)
- `VITE_FIREBASE_PROJECT_ID` (`farmfund-1e9cb`)
- `VITE_FIREBASE_STORAGE_BUCKET` (`farmfund-1e9cb.firebasestorage.app`)
- `VITE_FIREBASE_MESSAGING_SENDER_ID` (`651033285002`)
- `VITE_FIREBASE_APP_ID` (`1:651033285002:web:1f3d690a61c67e5414b873`)
- `VITE_FIREBASE_DATABASE_ID` (`(default)`)
