import { ref, watch } from 'vue'
import { useI18n } from './useI18n'

const NOTIFY_ON_END_KEY = 'banacanvas-notify-on-end'

/** Optional browser notification when a generation finishes. */
export function useEndNotification() {
  const { t } = useI18n()
  const notifyOnEnd = ref(localStorage.getItem(NOTIFY_ON_END_KEY) === 'true')

  watch(notifyOnEnd, (val) => {
    localStorage.setItem(NOTIFY_ON_END_KEY, String(val))
    if (val && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => undefined)
    }
  })

  function notify(success: boolean) {
    if (!notifyOnEnd.value || typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const title = success ? t('notificationSuccess') : t('notificationError')
    // Android Chrome does not support the Notification constructor reliably.
    // Reuse the app's existing PWA worker; this is not Web Push.
    void (async () => {
      try {
        const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined
        if (registration?.active) await registration.showNotification(title, { tag: 'banacanvas-generation' })
        else new Notification(title)
      } catch { /* A notification failure must never fail a completed generation. */ }
    })()
  }

  return { notifyOnEnd, notify }
}
