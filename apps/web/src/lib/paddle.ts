/**
 * Paddle.js in the browser: loads Paddle's checkout script once and opens the checkout as an overlay for a
 * transaction the API created. The page's CSP allows it: the script is added by our own (nonce-trusted) code
 * ('strict-dynamic'), and the checkout frame comes from buy.paddle.com (see src/lib/csp.ts).
 */
export interface PaddleClient {
  clientToken: string;
  environment: 'sandbox' | 'production';
}

interface PaddleEventData { name?: string }
interface PaddleJs {
  Environment: { set(environment: string): void };
  Initialize(options: { token: string; eventCallback?: (event: PaddleEventData) => void }): void;
  Checkout: { open(options: { transactionId: string; settings?: Record<string, unknown> }): void };
}

declare global {
  interface Window { Paddle?: PaddleJs }
}

const SCRIPT_URL = 'https://cdn.paddle.com/paddle/v2/paddle.js';
let loading: Promise<PaddleJs> | null = null;
let listener: ((event: PaddleEventData) => void) | null = null;

/** Loads and initializes Paddle.js once. Opening the page with `?_ptxn=…` (Paddle's own links) opens that checkout. */
export function loadPaddle(client: PaddleClient): Promise<PaddleJs> {
  if (loading) return loading;
  loading = new Promise<PaddleJs>((resolve, reject) => {
    const ready = () => {
      const paddle = window.Paddle;
      if (!paddle) {
        reject(new Error('Paddle did not load'));
        return;
      }
      if (client.environment === 'sandbox') paddle.Environment.set('sandbox');
      paddle.Initialize({ token: client.clientToken, eventCallback: (event) => listener?.(event) });
      resolve(paddle);
    };
    if (window.Paddle) {
      ready();
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = ready;
    script.onerror = () => {
      loading = null;
      reject(new Error('Paddle could not be reached'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** Opens the checkout overlay; `onEvent` hears `checkout.completed` and `checkout.closed`. */
export async function openPaddleCheckout(client: PaddleClient, transactionId: string, onEvent: (name: string) => void) {
  const paddle = await loadPaddle(client);
  listener = (event) => {
    if (event.name) onEvent(event.name);
  };
  paddle.Checkout.open({ transactionId, settings: { displayMode: 'overlay', theme: 'dark', locale: 'en' } });
}
