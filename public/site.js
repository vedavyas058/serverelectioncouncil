(() => {
  const loginButton = document.getElementById('loginLogoutBtn');
  const currentPath = window.location.pathname.replace(/\/$/, '');

  document.querySelectorAll('.sidebar li[onclick]').forEach((item) => {
    const target = item.getAttribute('onclick')?.match(/location\.href=['"]([^'"]+)/)?.[1];
    if (target && (currentPath === target.replace(/\.html$/, '') || currentPath.endsWith(target))) {
      item.setAttribute('aria-current', 'page');
    }
  });

  async function refreshLoginButton() {
    if (!loginButton) return;
    try {
      const response = await fetch('/api/auth/session', { credentials: 'same-origin' });
      loginButton.textContent = response.ok ? 'LOGOUT' : 'LOGIN';
      if (response.ok) {
        const session = await response.json();
        localStorage.setItem('loggedInUser', session.registrationNumber);
        localStorage.setItem('loggedIn', 'true');
      }
    } catch {
      loginButton.textContent = localStorage.getItem('loggedInUser') ? 'LOGOUT' : 'LOGIN';
    }
  }

  window.handleLoginLogout = async function handleLoginLogout() {
    if (loginButton?.textContent === 'LOGOUT') {
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      } finally {
        localStorage.removeItem('loggedInUser');
        localStorage.removeItem('loggedIn');
        window.location.assign('/login.html');
      }
      return;
    }
    window.location.assign('/login.html');
  };

  refreshLoginButton();
})();
