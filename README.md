# DualDrive Manager

Menedżer Google Drive (PWA) do przeglądania, zarządzania, podglądu, udostępniania i przesyłania plików między wieloma kontami Google Drive jednocześnie.

## Hosting na GitHub Pages (tryb statyczny bez serwera)

Projekt działa w pełni na **GitHub Pages** dzięki bezpośredniej integracji w przeglądarce z Google Drive API v3 (OAuth), Firebase Authentication oraz Firebase Realtime Database.

### 1. Wdrożenie przez GitHub Actions

Repozytorium zawiera gotowy workflow `.github/workflows/deploy-pages.yml`, który automatycznie wykrywa ścieżkę repozytorium (`/` lub `/<nazwa-repo>/`) i buduje paczkę PWA do folderu `dist/`.

1. Wypchnij kod do repozytorium GitHub (`main` lub `master`).
2. Otwórz **Settings → Pages** w repozytorium na GitHub.
3. W sekcji **Build and deployment → Source** wybierz **GitHub Actions**.
4. Workflow uruchomi się automatycznie przy każdym pushu (możesz też odpalić go ręcznie w zakładce **Actions**).

### 2. Autoryzacja domeny `github.io` w Firebase

Aby logowanie Google oraz połączenie kont Google Drive działało na domenie `https://<twoj-nick>.github.io`:

1. Otwórz **Firebase Console → Authentication → Settings → Authorized domains** dla projektów używanych przez aplikację (`dysk-googl` oraz `gen-lang-client-0016528738`).
2. Dodaj swoją domenę GitHub Pages, np. `<twoj-nick>.github.io`.
3. Jeśli używasz własnej domeny lub innego projektu OAuth, dodaj odpowiedni adres `https://<twoja-domena>` także w **Google Cloud Console → Credentials → OAuth 2.0 Client IDs → Authorized JavaScript origins**.

### 3. Opcjonalny własny backend Node.js

Domyślnie na GitHub Pages aplikacja uruchamia się w trybie przeglądarkowym (Google OAuth). Jeśli chcesz opcjonalnie podpiąć własny serwer `server.ts` (np. na Cloud Run, Render lub Railway), ustaw zmienną repozytorium GitHub (**Settings → Secrets and variables → Actions → Variables**):

- `VITE_API_BASE_URL` = adres Twojego backendu (np. `https://twoj-backend.example.com`)

## Uruchomienie lokalne (pełny serwer Express + Vite)

```bash
npm install
cp .env.example .env
npm run dev
```

Budowanie paczki produkcyjnej:

```bash
npm run build
```
