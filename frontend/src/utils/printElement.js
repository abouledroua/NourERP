// Prints one element on its own (A4), independent of the page around it.
// The element is copied into a hidden iframe together with the app's styles.
export function printElement(element, { title = document.title, lang = 'ar', dir = 'rtl' } = {}) {
  if (!element) return;

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')]
    .map(node => node.outerHTML)
    .join('\n');

  doc.open();
  doc.write(`<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="utf-8">
  <title>${title.replace(/</g, '&lt;')}</title>
  <base href="${location.origin}/">
  ${styles}
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    html, body { background: #fff !important; margin: 0; padding: 0; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    /* the page margin replaces the on-screen sheet padding */
    .enroll-sheet { padding: 0 !important; box-shadow: none !important; max-width: none !important; min-height: 276mm !important; }
  </style>
</head>
<body>${element.outerHTML}</body>
</html>`);
  doc.close();

  const cleanup = () => setTimeout(() => iframe.remove(), 500);
  const go = () => {
    // wait for images (logo / photo) before printing
    const imgs = [...doc.images].filter(img => !img.complete);
    Promise.all(imgs.map(img => new Promise(r => { img.onload = img.onerror = r; })))
      .then(() => {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        cleanup();
      });
  };
  if (doc.readyState === 'complete') setTimeout(go, 150);
  else iframe.onload = () => setTimeout(go, 150);
}
