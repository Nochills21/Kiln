import { createRoot } from 'react-dom/client';
import bridgeSource from '../../public/__kiln_preview_bridge.js?raw';
import { KilnPreviewPane, type KilnPreviewPayload } from './KilnPreviewPane';

declare global {
  interface Window {
    KilnPreview?: {
      open: (payload: KilnPreviewPayload) => void;
      close: () => void;
    };
    KILN_BROWSER_URL?: string;
  }
}

/**
 * Vanilla host for the React pane. The existing Kiln workspace dispatches
 * `kiln:preview` with the built page; no router or React rewrite is required.
 */
const host = document.getElementById('kiln-preview-root');
if (host) {
  const root = createRoot(host);
  let open = false;
  let nonce = 0;

  const close = () => {
    open = false;
    root.render(null);
    host.hidden = true;
    document.body.classList.remove('kiln-preview-open');
  };

  const show = (payload: KilnPreviewPayload) => {
    if (!payload || (!payload.html && !payload.url)) {
      close();
      return;
    }
    open = true;
    nonce += 1;
    host.hidden = false;
    document.body.classList.add('kiln-preview-open');
    root.render(
      <KilnPreviewPane
        key={nonce}
        {...payload}
        bridgeSource={bridgeSource}
        onClose={close}
      />,
    );
  };

  window.addEventListener('kiln:preview', (event) => {
    show((event as CustomEvent<KilnPreviewPayload>).detail);
  });

  window.KilnPreview = { open: show, close };
  if (!open) host.hidden = true;
}
