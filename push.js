import {vapidPublicKey} from './push-config.js';

export async function enablePush() {
  if (!vapidPublicKey) throw new Error('Web push setup is required. See the setup instructions in README.md.');
  if (!globalThis.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Web push is unavailable in this browser or page. Use a supported browser over HTTPS.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  const registration = await navigator.serviceWorker.register(new URL('./sw.js',location.href));
  const active = registration.active ? registration : await new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(new Error('The notification service worker did not activate. Reload and try again.')),8000);
    navigator.serviceWorker.ready.then(worker=>{clearTimeout(timer);resolve(worker);},reject);
  });
  const subscription = await active.pushManager.getSubscription() ||
    await active.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:vapidPublicKey});
  return subscription.toJSON();
}

export async function disablePush() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  } catch {
    // The persisted preference and cleared subscription list stop server sends.
  }
}
