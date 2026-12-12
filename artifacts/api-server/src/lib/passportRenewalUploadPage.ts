import { LANGUAGE_META, PASSPORT_RENEWAL_LABELS, RTL_LANGUAGES, SUPPORTED_LANGUAGES, type Language } from "@workspace/i18n";
import { APPLICATION_DOCUMENT_MAX_SIZE } from "./fileUploadValidation";
import { passportRenewalUploadCopy } from "./passportRenewalUploadCopy";

const maxSizeMb = Math.floor(APPLICATION_DOCUMENT_MAX_SIZE / (1024 * 1024));
const uploadCopyByLanguage = Object.fromEntries(SUPPORTED_LANGUAGES.map(language => [
  language, { ...passportRenewalUploadCopy[language], readConsent: PASSPORT_RENEWAL_LABELS[language].readConsent },
]));
const serializedCopy = JSON.stringify(uploadCopyByLanguage).replaceAll("<", "\\u003c");

export function renderPassportRenewalUpload(language: Language, nonce: string, aiAvailable: boolean): string {
  const copy = passportRenewalUploadCopy[language];
  const size = new Intl.NumberFormat(language).format(maxSizeMb);
  const languageOptions = SUPPORTED_LANGUAGES.map((code) => {
    const option = LANGUAGE_META[code];
    return `<option value="${code}" lang="${code}" dir="${option.dir}"${language === code ? " selected" : ""}>${option.nativeName}</option>`;
  }).join("");

  return `<!doctype html>
<html lang="${language}" dir="${LANGUAGE_META[language].dir}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${copy.title} | Find &amp; Study</title>
  <style nonce="${nonce}">
    :root {
      color-scheme: light;
      font: 100%/1.55 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #172640;
      background: #f3f6fb;
    }
    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body { margin: 0; }
    button { font: inherit; }
    button:focus-visible, select:focus-visible, .picker:focus-within {
      outline: 2px solid #1d4ed8;
      outline-offset: 3px;
    }
    header { background: #fff; border-bottom: 1px solid #dbe4f2; }
    .header-inner {
      width: min(calc(100% - 2rem), 68rem);
      min-height: 4rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: .75rem;
      margin-inline: auto;
    }
    .brand {
      color: #153579;
      font-size: 1rem;
      font-weight: 700;
      white-space: nowrap;
    }
    .brand img {
      display: block;
      width: min(10rem, 40vw);
      height: 2.5rem;
      object-fit: contain;
      object-position: left center;
    }
    html[dir="rtl"] .brand img { object-position: right center; }
    #page-language {
      max-width: min(46vw, 11rem);
      min-height: 44px;
      border: 1px solid #d8e3f8;
      border-radius: .5rem;
      padding: .35rem .6rem;
      background: #f5f8ff;
      color: #153579;
      font: inherit;
      font-size: .875rem;
      cursor: pointer;
    }
    main {
      width: min(calc(100% - 2rem), 34rem);
      margin: clamp(1rem, 5vh, 4rem) auto 2rem;
      padding: clamp(1.25rem, 5vw, 2.25rem);
      border: 1px solid #dbe4f2;
      border-top: 4px solid #153579;
      border-radius: 1.125rem;
      background: #fff;
      box-shadow: 0 .5rem 1.75rem rgb(23 38 64 / .06);
    }
    h1 {
      margin: 0 0 .625rem;
      color: #152644;
      font-size: clamp(1.625rem, 5vw, 2.25rem);
      line-height: 1.16;
      letter-spacing: -.025em;
      overflow-wrap: anywhere;
    }
    h1:focus { outline: none; }
    #description { margin: 0; color: #43546e; }
    form { margin-top: 1.25rem; }
    #file-guidance {
      margin: 0 0 .875rem;
      padding: .75rem .875rem;
      border-inline-start: 3px solid #8ea6d3;
      border-radius: .375rem;
      background: #f3f6fb;
      font-size: .9375rem;
    }
    .next-step { margin: .875rem 0 0; color: #43546e; font-size: .875rem; }
    #passport {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      clip-path: inset(50%);
      overflow: hidden;
    }
    .picker {
      position: relative;
      overflow: hidden;
      border: 1px dashed #8ea6d3;
      border-radius: .875rem;
      background: #f5f8ff;
      text-align: center;
    }
    .picker label {
      display: block;
      padding: 1.125rem .75rem;
      color: #153579;
      font-weight: 650;
      cursor: pointer;
    }
    .picker:has(input:disabled) label { cursor: wait; }
    #file-name {
      margin: 0;
      padding: 0 .75rem .875rem;
      color: #43546e;
      font-size: .875rem;
      overflow-wrap: anywhere;
    }
    #file-limits { margin: .625rem 0 1rem; color: #43546e; font-size: .875rem; }
    #ai-option {
      margin: 0 0 1rem;
      padding: .75rem;
      border: 1px solid #dbe4f2;
      border-radius: .625rem;
      font-size: .875rem;
    }
    #ai-option label { display: flex; align-items: flex-start; gap: .55rem; cursor: pointer; }
    #allow-ai { margin: .2em 0 0; width: 1rem; height: 1rem; flex-shrink: 0; accent-color: #153579; }
    #ai-providers { color: #43546e; margin: .375rem 0 0; overflow-wrap: anywhere; }
    #send {
      min-height: 48px;
      width: 100%;
      border: 1px solid #153579;
      border-radius: .625rem;
      padding: .625rem 1rem;
      background: #153579;
      color: #fff;
      font-weight: 650;
      cursor: pointer;
    }
    #send:disabled {
      border-color: #e4eaf4;
      background: #e4eaf4;
      color: #455672;
      cursor: default;
    }
    #status { margin: .875rem 0 0; color: #922a24; font-size: .9375rem; }
    #status:empty { margin: 0; }
  </style>
</head>
<body>
  <header>
    <div class="header-inner">
      <div class="brand">
        <span id="brand-name">Find &amp; Study</span>
        <img id="brand-logo" src="/api/settings/branding/logo?variant=header" alt="Find &amp; Study" hidden>
      </div>
      <select id="page-language" aria-label="${copy.language}" hidden>${languageOptions}</select>
    </div>
  </header>
  <main aria-labelledby="title">
    <h1 id="title" tabindex="-1" data-copy="title">${copy.title}</h1>
    <p id="description" data-copy="intro">${copy.intro}</p>
    <form id="upload" hidden>
      <p id="file-guidance" data-copy="guidance">${copy.guidance}</p>
      <div class="picker">
        <input id="passport" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          aria-describedby="file-guidance file-limits file-name" required>
        <label for="passport" data-copy="choose">${copy.choose}</label>
        <p id="file-name" aria-live="polite" dir="auto" hidden></p>
      </div>
      <p id="file-limits" data-copy="limits">${copy.limits.replace("{size}", size)}</p>
      <div id="ai-option" hidden>
        <label>
          <input id="allow-ai" type="checkbox" aria-describedby="ai-providers">
          <span data-copy="readConsent">${PASSPORT_RENEWAL_LABELS[language].readConsent}</span>
        </label>
        <p id="ai-providers" dir="ltr"></p>
      </div>
      <button id="send" type="submit" data-copy="upload" disabled>${copy.upload}</button>
      <p class="next-step" data-copy="next">${copy.next}</p>
    </form>
    <p id="status" role="status" aria-live="polite" aria-atomic="true"></p>
    <noscript><p>${copy.noScript}</p></noscript>
  </main>
  <script nonce="${nonce}">
    const copies = ${serializedCopy};
    const rtlLanguages = ${JSON.stringify(RTL_LANGUAGES)};
    const aiAvailable = ${aiAvailable};
    const maxMb = ${maxSizeMb};
    const maxBytes = ${APPLICATION_DOCUMENT_MAX_SIZE};
    const mimeByExtension = new Map([
      ['pdf', 'application/pdf'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
    ]);
    const supportedMime = new Set(mimeByExtension.values());
    const token = location.hash.slice(1);
    if (token) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    }

    const title = document.getElementById('title');
    const description = document.getElementById('description');
    const languageSelect = document.getElementById('page-language');
    const form = document.getElementById('upload');
    const input = document.getElementById('passport');
    const fileName = document.getElementById('file-name');
    const button = document.getElementById('send');
    const status = document.getElementById('status');
    const aiOption = document.getElementById('ai-option');
    const allowAi = document.getElementById('allow-ai');
    const aiProviders = document.getElementById('ai-providers');

    let language = document.documentElement.lang;
    let statusKey = null;
    let submitting = false;
    let selectedMime = null;
    let providerPolicyHash = null;

    function showStatus(key) {
      statusKey = key;
      status.textContent = key ? copies[language][key] : '';
    }

    function setLanguage(next) {
      language = next;
      const copy = copies[next];
      const size = new Intl.NumberFormat(next).format(maxMb);
      document.documentElement.lang = next;
      document.documentElement.dir = rtlLanguages.includes(next) ? 'rtl' : 'ltr';
      document.title = copy[title.dataset.copy] + ' | Find & Study';
      languageSelect.value = next;
      languageSelect.setAttribute('aria-label', copy.language);
      for (const node of document.querySelectorAll('[data-copy]')) {
        node.textContent = copy[node.dataset.copy].replace('{size}', size);
      }
      showStatus(statusKey);
    }

    function showResult(titleKey, descriptionKey) {
      form.hidden = true;
      title.dataset.copy = titleKey;
      description.dataset.copy = descriptionKey;
      showStatus(null);
      setLanguage(language);
      title.focus();
    }

    function findMime(file) {
      if (supportedMime.has(file.type)) return file.type;
      if (file.type && file.type !== 'application/octet-stream') return null;
      return mimeByExtension.get(file.name.toLowerCase().split('.').pop()) ?? null;
    }

    function readBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reader.onabort = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
    }

    async function loadAiPolicy() {
      try {
        const response = await fetch(location.pathname + '/ai-policy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          redirect: 'error',
        });
        if (!response.ok) return;
        const policy = await response.json();
        if (typeof policy.hash !== 'string' || !Array.isArray(policy.providers) || !policy.providers.length) return;
        providerPolicyHash = policy.hash;
        const names = new Map([['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['gemini', 'Google Gemini']]);
        aiProviders.textContent = policy.providers.map(provider => (names.get(provider.provider) || provider.provider) + ' · ' + provider.model).join(' / ');
        aiOption.hidden = !selectedMime;
      } catch {
        // Manual upload stays available.
      }
    }

    const logo = document.getElementById('brand-logo');
    function displayLogo() {
      if (logo.naturalWidth > 0) {
        logo.hidden = false;
        document.getElementById('brand-name').hidden = true;
      }
    }
    logo.addEventListener('load', displayLogo, { once: true });
    if (logo.complete) displayLogo();

    languageSelect.addEventListener('change', () => setLanguage(languageSelect.value));
    languageSelect.hidden = false;
    if (token) {
      form.hidden = false;
      if (aiAvailable) void loadAiPolicy();
    } else showResult('closedTitle', 'missing');
    window.addEventListener('hashchange', () => {
      if (location.hash && !submitting) location.reload();
    });

    input.addEventListener('change', () => {
      const file = input.files[0];
      selectedMime = file && file.size > 0 && file.size <= maxBytes ? findMime(file) : null;
      if (file && !selectedMime) input.value = '';
      fileName.textContent = selectedMime ? file.name : '';
      fileName.hidden = !selectedMime;
      button.disabled = !selectedMime;
      allowAi.checked = false;
      aiOption.hidden = !selectedMime || !providerPolicyHash;
      showStatus(file && !selectedMime ? 'invalid' : null);
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const file = input.files[0];
      if (!file || !selectedMime || submitting) return;
      submitting = true;
      input.disabled = button.disabled = allowAi.disabled = true;
      const aiConsent = providerPolicyHash && allowAi.checked
        ? { providerPolicyHash, providerConsent: true } : {};
      form.setAttribute('aria-busy', 'true');
      button.dataset.copy = 'uploading';
      showStatus(null);
      setLanguage(language);

      try {
        const base64 = await readBase64(file);
        const response = await fetch(location.pathname, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, mime: selectedMime, base64, ...aiConsent }),
          redirect: 'error',
        });
        if (response.ok) showResult('successTitle', 'success');
        else if (response.status === 404) showResult('closedTitle', 'closed');
        else if (response.status === 409) showResult('pendingTitle', 'pending');
        else if (response.status === 429) showStatus('limited');
        else showStatus(response.status === 400 ? 'invalid' : 'interrupted');
      } catch {
        showStatus('interrupted');
      } finally {
        if (location.hash && location.hash.slice(1) !== token) {
          location.reload();
          return;
        }
        submitting = false;
        input.disabled = button.disabled = allowAi.disabled = false;
        form.removeAttribute('aria-busy');
        button.dataset.copy = 'upload';
        setLanguage(language);
      }
    });
  </script>
</body>
</html>`;
}
