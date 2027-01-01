const listeners = new Set()
let nextToastId = 0
let lastSuccessToastTime = 0

export function publishToast({ type, message, details = [] }) {
  if (type === 'success') {
    lastSuccessToastTime = Date.now()
  }
  const toast = { id: ++nextToastId, type, message, details }
  for (const listener of listeners) listener(toast)
}

export function wasSuccessToastRecentlyPublished(windowMs = 300) {
  return Date.now() - lastSuccessToastTime < windowMs
}

export function subscribeToToasts(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
