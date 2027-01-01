// Web runtime opens One User's login after a short countdown on the login
// page. A short-lived guard stops callback/401 redirect loops.
const GUARD_KEY = 'one:oidc-redirect-at';
const GUARD_MS = 15_000;
export const WEB_SESSION_CHANGED = 'one-browser:web-session-changed';

export function notifyWebSessionChange() {
  try {
    localStorage.setItem(WEB_SESSION_CHANGED, String(Date.now()));
  } catch {
    // The new session still works when cross-tab storage is unavailable.
  }
}

export function markLoginRedirect() {
  try {
    sessionStorage.setItem(GUARD_KEY, String(Date.now()));
  } catch {
    // The browser cookie still binds the login.
  }
}

export function recentlyRedirected() {
  try {
    return (
      Date.now() - Number(sessionStorage.getItem(GUARD_KEY) ?? 0) < GUARD_MS
    );
  } catch {
    return false;
  }
}

export function sessionEstablished() {
  try {
    sessionStorage.removeItem(GUARD_KEY);
  } catch {
    // No redirect hint to clear.
  }
}
