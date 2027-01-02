export interface HomePageOptions {
  version: string;
  demoMode: boolean;
  authRequired: boolean;
}

/**
 * Built-in landing / directory page served at `/` for browser navigations when
 * no external static site is configured (STATIC_SITE_DIR). It is public and
 * contains no secrets: it only documents entry points and shows live status
 * from the public `/health` and `/ready` probes.
 */
export function renderHomePage(options: HomePageOptions): string {
  const { version, demoMode, authRequired } = options;

  const modeBadge = demoMode
    ? '<span class="badge badge-warn">Mode démo · lecture seule</span>'
    : `<span class="badge">v${escapeHtml(version)}</span>`;

  const authBanner = demoMode
    ? '<div class="banner banner-warn"><strong>Mode démo actif.</strong> Les requêtes de modification (POST, PATCH, PUT, DELETE) sont désactivées ; la consultation reste disponible.</div>'
    : authRequired
    ? '<div class="banner"><strong>Authentification active.</strong> Le CRM demande le mot de passe du workspace ; l’API et MCP demandent une clé API (<code>Authorization: Bearer …</code> ou <code>X-API-Key</code>).</div>'
    : '<div class="banner banner-warn"><strong>Authentification désactivée.</strong> Instance locale sans protection : ne l’expose pas sur un réseau non fiable et configure <code>CRM_PASSWORD</code> et/ou <code>API_KEYS</code>.</div>';

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>RelayDesk — Accueil, routes et alias</title>
  <meta name="description" content="Point d'entrée RelayDesk : CRM, pairing WhatsApp, MCP, API REST, santé et alias." />
  <link rel="icon" type="image/svg+xml" href="/profiles/logo-icon.svg" />
  <style>
    :root {
      --bg: #f6f7fb;
      --bg-soft: #eef1f8;
      --surface: #ffffff;
      --surface-2: #f9fafc;
      --text: #111827;
      --muted: #5b6474;
      --faint: #7c8596;
      --border: #dde2ec;
      --accent: #128c5a;
      --accent-strong: #0f744b;
      --accent-soft: #e2f5ec;
      --blue: #2f5fe3;
      --blue-soft: #e8eeff;
      --warn: #9a6700;
      --warn-soft: #fff4d6;
      --code-bg: #f1f4f9;
      --shadow: 0 20px 50px rgba(17, 24, 39, 0.08);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0c1017;
        --bg-soft: #121824;
        --surface: #141b26;
        --surface-2: #182130;
        --text: #eef2f8;
        --muted: #a4afc2;
        --faint: #7f8ba1;
        --border: #263244;
        --accent: #42d392;
        --accent-strong: #66e2aa;
        --accent-soft: #123326;
        --blue: #8aa8ff;
        --blue-soft: #18264a;
        --warn: #ffd166;
        --warn-soft: #33290e;
        --code-bg: #0f1622;
        --shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
      }
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 8% -10%, var(--accent-soft) 0, transparent 36rem),
        radial-gradient(circle at 96% 4%, var(--blue-soft) 0, transparent 32rem),
        var(--bg);
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--blue); text-decoration-thickness: 1px; text-underline-offset: 3px; }
    a:hover { color: var(--accent-strong); }
    code, pre, .mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    code {
      font-size: 0.9em;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.12em 0.38em;
      white-space: nowrap;
    }
    pre {
      margin: 0;
      padding: 14px 16px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow-x: auto;
      font-size: 12.5px;
      line-height: 1.6;
    }
    pre code { background: transparent; border: 0; padding: 0; white-space: pre; font-size: inherit; }
    .wrap { width: min(1120px, calc(100% - 32px)); margin: 0 auto; }
    header.top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 26px 0 10px;
      flex-wrap: wrap;
    }
    .brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.02em; }
    .brand img { width: 32px; height: 32px; border-radius: 8px; display: block; }
    .brand small { display: block; font-weight: 500; color: var(--muted); font-size: 12px; letter-spacing: 0; }
    .top-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--muted);
      font-size: 12px;
      font-weight: 600;
    }
    .badge-warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      text-decoration: none;
      font-weight: 600;
      font-size: 14px;
      transition: transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease;
    }
    .btn:hover { transform: translateY(-1px); color: var(--text); border-color: var(--faint); box-shadow: 0 8px 22px rgba(17, 24, 39, 0.08); }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .btn-primary:hover { background: var(--accent-strong); color: #fff; }
    .btn-lg { padding: 12px 18px; font-size: 15px; }
    .hero {
      display: grid;
      grid-template-columns: minmax(0, 1.25fr) minmax(280px, 0.75fr);
      gap: 26px;
      align-items: stretch;
      padding: 34px 0 18px;
    }
    .hero-copy { padding: 10px 0; }
    .kicker {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--accent-strong);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      margin-bottom: 12px;
    }
    h1 {
      margin: 0 0 14px;
      font-size: clamp(34px, 5vw, 56px);
      line-height: 1.03;
      letter-spacing: -0.045em;
    }
    .lede {
      margin: 0 0 22px;
      max-width: 60ch;
      color: var(--muted);
      font-size: 17px;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px; }
    .banner {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      padding: 11px 14px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--muted);
      font-size: 13px;
    }
    .banner strong { color: var(--text); }
    .banner-warn { background: var(--warn-soft); border-color: transparent; color: var(--warn); }
    .banner-warn strong { color: var(--warn); }
    .status-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 20px;
      box-shadow: var(--shadow);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .status-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-weight: 700; }
    .live { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--faint); display: inline-block; }
    .dot.ok { background: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft); }
    .dot.err { background: #e5484d; box-shadow: 0 0 0 4px rgba(229, 72, 77, 0.14); }
    .status-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      align-items: baseline;
      padding: 9px 0;
      border-bottom: 1px dashed var(--border);
      font-size: 14px;
    }
    .status-row:last-of-type { border-bottom: 0; }
    .status-row span { color: var(--muted); }
    .status-row strong { font-weight: 600; text-align: right; word-break: break-word; }
    .status-foot { margin-top: auto; padding-top: 6px; color: var(--faint); font-size: 12px; }
    section { padding: 30px 0 8px; }
    .section-head { display: flex; align-items: end; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 16px; }
    h2 { margin: 0; font-size: clamp(23px, 3vw, 32px); letter-spacing: -0.03em; }
    .section-head p { margin: 6px 0 0; color: var(--muted); max-width: 72ch; }
    .cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
    .card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 18px;
      border-radius: 16px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: inherit;
      text-decoration: none;
      transition: transform 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
    }
    a.card:hover { transform: translateY(-2px); border-color: var(--accent); box-shadow: 0 14px 34px rgba(17, 24, 39, 0.08); color: inherit; }
    .card-top { display: flex; justify-content: space-between; gap: 10px; align-items: center; }
    .card-icon { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent-strong); font-weight: 700; font-size: 13px; }
    .card-tag { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--faint); }
    .card h3 { margin: 0; font-size: 18px; letter-spacing: -0.02em; }
    .card p { margin: 0; color: var(--muted); font-size: 13.5px; }
    .card .path { color: var(--blue); font-size: 12.5px; font-weight: 600; }
    .card .card-foot { margin-top: auto; padding-top: 6px; font-size: 12px; color: var(--faint); }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px;
    }
    .panel h3 { margin: 0 0 8px; font-size: 17px; letter-spacing: -0.02em; }
    .panel p { margin: 0 0 12px; color: var(--muted); font-size: 14px; }
    .panel ul { margin: 8px 0 0; padding-left: 18px; color: var(--muted); font-size: 13.5px; }
    .panel li { margin: 5px 0; }
    .panel li strong { color: var(--text); }
    .table-wrap {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      overflow-x: auto;
    }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; min-width: 760px; }
    th, td { text-align: left; padding: 11px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.07em; color: var(--faint); background: var(--surface-2); white-space: nowrap; }
    tr:last-child td { border-bottom: 0; }
    td code { white-space: nowrap; }
    .alias { display: flex; flex-wrap: wrap; gap: 5px; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--muted);
      white-space: nowrap;
    }
    .pill-get { background: var(--blue-soft); color: var(--blue); border-color: transparent; }
    .pill-post { background: var(--accent-soft); color: var(--accent-strong); border-color: transparent; }
    .pill-admin { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
    ol.steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: 10px; }
    ol.steps li {
      counter-increment: step;
      display: grid;
      grid-template-columns: 30px minmax(0, 1fr);
      gap: 12px;
      align-items: start;
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
    }
    ol.steps li::before {
      content: counter(step);
      width: 26px;
      height: 26px;
      border-radius: 8px;
      display: grid;
      place-items: center;
      background: var(--accent);
      color: #fff;
      font-weight: 700;
      font-size: 13px;
    }
    ol.steps strong { display: block; margin-bottom: 2px; }
    ol.steps span { color: var(--muted); font-size: 13.5px; }
    footer { padding: 34px 0 42px; color: var(--faint); font-size: 12px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; border-top: 1px solid var(--border); margin-top: 34px; }
    @media (max-width: 900px) {
      .hero { grid-template-columns: 1fr; }
      .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 640px) {
      .cards, .grid-2 { grid-template-columns: 1fr; }
      h1 { font-size: 38px; }
      .top-right .btn { padding: 9px 12px; font-size: 13px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="top">
      <div class="brand">
        <img src="/profiles/logo-icon.svg" alt="" width="32" height="32" />
        <div>RelayDesk<small>Passerelle WhatsApp · CRM local · MCP</small></div>
      </div>
      <div class="top-right">
        ${modeBadge}
        <a class="btn" href="/qr?account=default">Associer WhatsApp</a>
        <a class="btn btn-primary" href="/profiles">Ouvrir le CRM →</a>
      </div>
    </header>

    <main>
      <section class="hero" style="padding-top:22px">
        <div class="hero-copy">
          <div class="kicker">Point d’entrée unique</div>
          <h1>Bienvenue sur RelayDesk.</h1>
          <p class="lede">
            Tu es à la racine de l’instance (<code>/</code>). Cette page sert de guide :
            ouvre le CRM, associe un compte WhatsApp, connecte un client MCP ou vérifie
            l’état du service. Toutes les routes et leurs alias sont listés plus bas.
          </p>
          <div class="actions">
            <a class="btn btn-primary btn-lg" href="/profiles">Ouvrir le CRM · /profiles</a>
            <a class="btn btn-lg" href="#routes">Voir toutes les routes</a>
            <a class="btn btn-lg" href="#mcp">Configurer MCP</a>
          </div>
          ${authBanner}
        </div>

        <aside class="status-card" aria-label="État de l’instance">
          <div class="status-head">
            <span>État de l’instance</span>
            <span class="live"><i id="live-dot" class="dot"></i><span id="live-label">Vérification…</span></span>
          </div>
          <div class="status-row"><span>Service</span><strong id="st-server">—</strong></div>
          <div class="status-row"><span>Base SQLite</span><strong id="st-ready">—</strong></div>
          <div class="status-row"><span>Comptes WhatsApp</span><strong id="st-accounts">—</strong></div>
          <div class="status-row"><span>Version</span><strong id="st-version">v${escapeHtml(version)}</strong></div>
          <div class="status-foot">
            Sondes publiques : <a href="/health" target="_blank" rel="noopener">/health</a>
            · <a href="/ready" target="_blank" rel="noopener">/ready</a>
          </div>
        </aside>
      </section>

      <section id="shortcuts">
        <div class="section-head">
          <div>
            <h2>Raccourcis principaux</h2>
            <p>Les quatre portes d’entrée du projet, avec leur chemin direct.</p>
          </div>
        </div>
        <div class="cards">
          <a class="card" href="/profiles">
            <div class="card-top"><span class="card-icon">CRM</span><span class="card-tag">Interface</span></div>
            <h3>CRM Contact Intelligence</h3>
            <p>Contacts, profils de rédaction, historique, recherche, suivi, pipeline et approbations outbound.</p>
            <span class="path">/profiles</span>
            <span class="card-foot">Connexion navigateur (CRM_PASSWORD) ou accès déjà ouvert</span>
          </a>
          <a class="card" href="/qr?account=default">
            <div class="card-top"><span class="card-icon">QR</span><span class="card-tag">WhatsApp</span></div>
            <h3>Associer un compte WhatsApp</h3>
            <p>Page de pairing local : scanne le QR depuis WhatsApp → Appareils connectés.</p>
            <span class="path">/qr?account=default</span>
            <span class="card-foot">Accès admin requis (session CRM ou clé admin)</span>
          </a>
          <a class="card" href="#mcp">
            <div class="card-top"><span class="card-icon">MCP</span><span class="card-tag">Agents</span></div>
            <h3>Serveur MCP</h3>
            <p>Endpoint Streamable HTTP pour Claude, Cursor, Postman et autres clients MCP. 73 outils exposés.</p>
            <span class="path">/mcp</span>
            <span class="card-foot">Clé API requise · scopes read / draft / send / admin</span>
          </a>
          <a class="card" href="#auth">
            <div class="card-top"><span class="card-icon">API</span><span class="card-tag">REST</span></div>
            <h3>API REST</h3>
            <p>Comptes, profils, recherche, brouillons outbound, outbox, tâches, analytics et sémantique.</p>
            <span class="path">/api/*</span>
            <span class="card-foot">GET : scope read · mutations : scope admin</span>
          </a>
          <a class="card" href="/health" target="_blank" rel="noopener">
            <div class="card-top"><span class="card-icon">+</span><span class="card-tag">Ops</span></div>
            <h3>Santé et disponibilité</h3>
            <p>Sonde publique de santé et test de connexion SQLite pour Docker et reverse proxies.</p>
            <span class="path">/health · /status · /ready</span>
            <span class="card-foot">Sans authentification</span>
          </a>
          <a class="card" href="#routes">
            <div class="card-top"><span class="card-icon">≡</span><span class="card-tag">Guide</span></div>
            <h3>Guide des alias</h3>
            <p>Tableau complet des routes, des alias MCP à la racine et des méthodes disponibles.</p>
            <span class="path">#routes</span>
            <span class="card-foot">Tout ce que l’instance expose publiquement</span>
          </a>
        </div>
      </section>

      <section id="routes">
        <div class="section-head">
          <div>
            <h2>Routes, alias et points d’entrée</h2>
            <p>Chaque ligne indique le chemin principal, ses alias éventuels et le niveau d’accès attendu.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Fonction</th><th>Chemin / alias</th><th>Méthode</th><th>Accès</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Accueil et annuaire</strong><br /><span style="color:var(--faint)">Cette page</span></td>
                <td><code>/</code> <span style="color:var(--faint)">(HTML si <code>Accept: text/html</code>)</span><br /><span style="color:var(--faint)">JSON : <code>Accept: application/json</code> ou curl</span></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Public</td>
              </tr>
              <tr>
                <td><strong>CRM complet</strong></td>
                <td class="alias"><code>/profiles</code><span class="pill">alias</span><code>/profiles/</code><code>/profiles/index.html</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Écran de connexion public, données protégées</td>
              </tr>
              <tr>
                <td><strong>Pairing WhatsApp</strong></td>
                <td><code>/qr?account=default</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Admin (session CRM ou clé <code>admin</code>)</td>
              </tr>
              <tr id="mcp">
                <td><strong>MCP Streamable HTTP</strong></td>
                <td>
                  <code>/mcp</code><br />
                  <span class="pill">alias racine</span> <code>/</code> avec <code>POST</code>, <code>DELETE</code> ou header <code>Mcp-Session-Id</code><br />
                  <span class="pill">alias</span> <code>/sse</code> avec header <code>Mcp-Session-Id</code>
                </td>
                <td><span class="pill pill-post">POST</span> <span class="pill pill-get">GET</span> <span class="pill">DELETE</span></td>
                <td>Clé API (Bearer ou X-API-Key)</td>
              </tr>
              <tr>
                <td><strong>MCP SSE historique</strong></td>
                <td>
                  <code>/sse</code> (<code>Accept: text/event-stream</code>)<br />
                  <span class="pill">alias racine</span> <code>/</code> (<code>Accept: text/event-stream</code>)<br />
                  <code>/messages?sessionId=…</code> pour poster
                </td>
                <td><span class="pill pill-get">GET</span> <span class="pill pill-post">POST</span></td>
                <td>Clé API (Bearer ou X-API-Key)</td>
              </tr>
              <tr>
                <td><strong>Santé</strong></td>
                <td class="alias"><code>/health</code><span class="pill">alias</span><code>/status</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Public (télémétrie détaillée seulement si autorisé)</td>
              </tr>
              <tr>
                <td><strong>Disponibilité</strong></td>
                <td><code>/ready</code> <span style="color:var(--faint)">(teste SQLite)</span></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Public</td>
              </tr>
              <tr>
                <td><strong>Session et authentification</strong></td>
                <td class="alias"><code>/api/auth/session</code><code>/api/auth/login</code><code>/api/auth/setup</code><code>/api/auth/logout</code></td>
                <td><span class="pill pill-get">GET</span> <span class="pill pill-post">POST</span></td>
                <td>Public (cookie <code>relaydesk_session</code> HttpOnly)</td>
              </tr>
              <tr>
                <td><strong>Comptes WhatsApp</strong></td>
                <td class="alias"><code>/api/accounts</code><code>/api/accounts/:id</code><code>/api/accounts/:id/reconnect</code><code>/api/accounts/:id/qr.svg</code></td>
                <td><span class="pill pill-get">GET</span> <span class="pill pill-post">POST</span> <span class="pill">PUT</span> <span class="pill">DELETE</span></td>
                <td>GET : read · mutations et QR : admin</td>
              </tr>
              <tr>
                <td><strong>Profils et messages</strong></td>
                <td class="alias"><code>/api/profiles</code><code>/api/profiles/:jid</code><code>/api/profiles/:jid/messages</code><code>/api/profiles/:jid/brief</code><code>/api/profiles/:jid/avatar</code><code>/api/profiles/events</code> <span style="color:var(--faint)">(SSE)</span></td>
                <td><span class="pill pill-get">GET</span> <span class="pill">PUT</span> <span class="pill pill-post">POST</span></td>
                <td>GET : read · mutations : admin</td>
              </tr>
              <tr>
                <td><strong>Recherche et analytics</strong></td>
                <td class="alias"><code>/api/search?q=…</code><code>/api/analytics</code><code>/api/semantic/status</code><code>/api/semantic/search</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>read</td>
              </tr>
              <tr>
                <td><strong>Brouillons outbound</strong></td>
                <td class="alias"><code>/api/outbound/drafts</code><code>/api/outbound/drafts/:id</code><code>/api/outbound/drafts/:id/approve</code><code>/api/outbound/drafts/:id/send</code><code>/api/outbound/drafts/:id/reject</code><code>/api/outbound/drafts/:id/cancel</code></td>
                <td><span class="pill pill-get">GET</span> <span class="pill pill-post">POST</span> <span class="pill">PATCH</span></td>
                <td>GET : read · approbation/envoi : admin</td>
              </tr>
              <tr>
                <td><strong>Outbox, rappels et tâches</strong></td>
                <td class="alias"><code>/api/outbox</code><code>/api/outbox/:id/retry</code><code>/api/outbox/:id/cancel</code><code>/api/reminders</code><code>/api/tasks</code></td>
                <td><span class="pill pill-get">GET</span> <span class="pill pill-post">POST</span> <span class="pill">PATCH</span> <span class="pill">DELETE</span></td>
                <td>GET : read · mutations : admin</td>
              </tr>
              <tr>
                <td><strong>Statut MCP</strong></td>
                <td><code>/api/mcp/status</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>read</td>
              </tr>
              <tr>
                <td><strong>Médias de messages</strong></td>
                <td><code>/media/:messageId</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>read (ou session CRM)</td>
              </tr>
              <tr>
                <td><strong>Assets du CRM</strong></td>
                <td><code>/profiles/app.js</code>, <code>/profiles/styles.css</code>, <code>/profiles/logo.svg</code>, <code>/profiles/logo-icon.svg</code></td>
                <td><span class="pill pill-get">GET</span></td>
                <td>Public (nécessaires à l’écran de connexion)</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p style="color:var(--faint);font-size:12px;margin:10px 2px 0">
          Astuce : un client non navigateur qui appelle <code>/</code> sans header <code>Accept: text/html</code>
          reçoit le JSON de statut. Les alias MCP à la racine ne s’activent que si la requête porte
          <code>Mcp-Session-Id</code> ou <code>Accept: text/event-stream</code>.
        </p>
      </section>

      <section id="auth">
        <div class="section-head">
          <div>
            <h2>Authentification et scopes</h2>
            <p>Deux mondes séparés : le navigateur utilise une session, les clients API/MCP utilisent une clé.</p>
          </div>
        </div>
        <div class="grid-2">
          <article class="panel">
            <h3>Navigateur · CRM</h3>
            <p>
              Ouvre <a href="/profiles">/profiles</a>. Si l’authentification est active, l’écran de
              connexion demande le mot de passe défini par <code>CRM_PASSWORD</code> (ou configuré au
              premier lancement). La session est conservée dans un cookie <code>HttpOnly</code>.
            </p>
            <ul>
              <li><strong>CRM</strong> : contacts, profils, recherche, approbations, pipeline.</li>
              <li><strong>QR</strong> : la page <code>/qr</code> exige une session admin ou une clé admin.</li>
              <li><strong>Session</strong> : <code>GET /api/auth/session</code> indique l’état connecté.</li>
            </ul>
          </article>
          <article class="panel" id="mcp-guide">
            <h3>API REST et MCP</h3>
            <p>Envoie la clé dans un header (ne la mets pas dans l’URL) :</p>
            <pre><code>Authorization: Bearer &lt;API_KEY&gt;
# ou
X-API-Key: &lt;API_KEY&gt;</code></pre>
            <ul>
              <li><code>read</code> : lectures <code>GET /api/*</code>, médias et outils MCP de lecture.</li>
              <li><code>draft</code> / <code>send</code> : brouillons et envois MCP selon les outils.</li>
              <li><code>admin</code> : mutations REST (<code>POST</code>, <code>PATCH</code>, <code>PUT</code>, <code>DELETE</code>), QR et approbations.</li>
              <li>Une clé non-admin sur une mutation reçoit <code>401 Unauthorized</code>.</li>
            </ul>
          </article>
        </div>
      </section>

      <section id="mcp">
        <div class="section-head">
          <div>
            <h2>Connecter un client MCP</h2>
            <p>Le transport recommandé est Streamable HTTP sur <code>/mcp</code> (alias racine possible).</p>
          </div>
        </div>
        <div class="grid-2">
          <article class="panel">
            <h3>1. URL et en-têtes</h3>
            <pre><code>URL  : http://localhost:8080/mcp
Auth : Authorization: Bearer &lt;API_KEY&gt;
       (ou X-API-Key: &lt;API_KEY&gt;)
Accept: application/json, text/event-stream</code></pre>
            <p style="margin-top:12px">
              Le client doit d’abord envoyer <code>initialize</code>, puis conserver le header
              <code>Mcp-Session-Id</code> renvoyé par le serveur pour les requêtes suivantes
              (<code>notifications/initialized</code>, <code>tools/list</code>, <code>tools/call</code>…).
            </p>
          </article>
          <article class="panel">
            <h3>2. Test rapide en JSON-RPC</h3>
            <pre><code>POST /mcp
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": { "name": "mon-client", "version": "1.0" }
  }
}</code></pre>
            <p style="margin-top:12px">
              Le dossier <code>/api/mcp/status</code> confirme le nombre d’outils disponibles.
              La collection Postman locale et le guide <code>HOW_TO_USE.md</code> contiennent des
              exemples prêts à l’emploi.
            </p>
          </article>
        </div>
      </section>

      <section id="quickstart">
        <div class="section-head">
          <div>
            <h2>Démarrage rapide</h2>
            <p>Parcours conseillé pour une nouvelle instance ou un nouvel utilisateur.</p>
          </div>
        </div>
        <ol class="steps">
          <li>
            <div><strong>Ouvrir le CRM</strong><span>Va sur <a href="/profiles">/profiles</a>, puis connecte-toi avec le mot de passe du workspace si demandé.</span></div>
          </li>
          <li>
            <div><strong>Associer WhatsApp</strong><span>Dans le CRM ou sur <a href="/qr?account=default">/qr?account=default</a>, scanne le QR avec WhatsApp → Appareils connectés → Associer un appareil.</span></div>
          </li>
          <li>
            <div><strong>Vérifier l’état</strong><span>Consulte <a href="/health">/health</a> et <a href="/ready">/ready</a> : le service doit être en ligne et la base prête.</span></div>
          </li>
          <li>
            <div><strong>Connecter un agent MCP</strong><span>Configure ton client avec l’URL <code>/mcp</code> et une clé API adaptée aux outils que tu veux autoriser.</span></div>
          </li>
          <li>
            <div><strong>Tester l’API REST</strong><span>Utilise la clé <code>read</code> pour les GET, puis une clé <code>admin</code> pour les brouillons, approbations et envois.</span></div>
          </li>
        </ol>
      </section>
    </main>

    <footer>
      <span>RelayDesk v${escapeHtml(version)} · instance auto-hébergée</span>
      <span><a href="/profiles">/profiles</a> · <a href="/qr?account=default">/qr</a> · <a href="/health">/health</a> · <a href="/ready">/ready</a></span>
    </footer>
  </div>

  <script>
    (function () {
      var dot = document.getElementById('live-dot');
      var label = document.getElementById('live-label');
      var server = document.getElementById('st-server');
      var ready = document.getElementById('st-ready');
      var accounts = document.getElementById('st-accounts');
      var version = document.getElementById('st-version');

      function setLive(ok, text) {
        if (dot) dot.className = 'dot ' + (ok ? 'ok' : 'err');
        if (label) label.textContent = text;
      }

      function getJson(url) {
        return fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' })
          .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); });
      }

      Promise.all([getJson('/health'), getJson('/ready')])
        .then(function (results) {
          var health = results[0];
          var readiness = results[1];
          var h = health.body || {};
          var r = readiness.body || {};

          if (health.ok && h.status === 'online') {
            setLive(true, 'En ligne');
            if (server) server.textContent = 'En ligne';
          } else {
            setLive(false, 'Indisponible');
            if (server) server.textContent = 'Indisponible';
          }

          if (readiness.ok && r.status === 'ready') {
            if (ready) ready.textContent = 'Prête';
          } else {
            if (ready) ready.textContent = 'Non prête';
          }

          if (accounts) {
            if (typeof h.accounts_total === 'number') {
              accounts.textContent = String(h.accounts_connected || 0) + ' / ' + String(h.accounts_total) + ' connecté(s)';
            } else {
              accounts.textContent = '—';
            }
          }

          if (version && h.version) version.textContent = 'v' + h.version;
        })
        .catch(function () {
          setLive(false, 'Indisponible');
          if (server) server.textContent = 'Indisponible';
          if (ready) ready.textContent = '—';
          if (accounts) accounts.textContent = '—';
        });
    })();
  </script>
</body>
</html>`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
