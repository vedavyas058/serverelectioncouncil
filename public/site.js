(() => {

  'use strict';

  const loginButton =
    document.getElementById('loginLogoutBtn');

  const currentPath =
    window.location.pathname.replace(/\/$/, '');

  let authenticated = false;

  let signingOut = false;

  // ================================
  // ACTIVE NAVIGATION
  // ================================

  document.querySelectorAll('.sidebar li[onclick]')
    .forEach((item) => {

      const target = item
        .getAttribute('onclick')
        ?.match(/location\.href\s*=\s*['"]([^'"]+)/)?.[1];

      if (!target) return;

      const targetPath = new URL(
        target,
        window.location.origin
      ).pathname.replace(/\/$/, '');

      if (
        currentPath === targetPath ||
        currentPath === targetPath.replace(/\.html$/, '')
      ) {

        item.setAttribute('aria-current', 'page');

      }

    });

  // ================================
  // CLEAR LOCAL SESSION
  // ================================

  function clearSession() {

    authenticated = false;

    try {

      localStorage.removeItem('loggedInUser');

      localStorage.removeItem('loggedIn');

    } catch {

      // Browser storage may be unavailable.

    }

  }

  // ================================
  // SAVE LOCAL SESSION
  // ================================

  function saveSession(registrationNumber) {

    authenticated = true;

    try {

      localStorage.setItem(
        'loggedInUser',
        registrationNumber
      );

      localStorage.setItem(
        'loggedIn',
        'true'
      );

    } catch {

      // Server session remains authoritative.

    }

  }

  // ================================
  // VERIFY LOGIN STATUS
  // ================================

  async function refreshLoginButton() {

    if (!loginButton) return;

    try {

      const response = await fetch(
        '/api/auth/session',
        {
          credentials: 'same-origin',
          cache: 'no-store'
        }
      );

      if (!response.ok) {

        clearSession();

        loginButton.textContent = 'LOGIN';

        return;

      }

      const session = await response.json();

      if (
        session.authenticated &&
        session.registrationNumber
      ) {

        saveSession(session.registrationNumber);

        loginButton.textContent = 'LOGOUT';

      } else {

        clearSession();

        loginButton.textContent = 'LOGIN';

      }

    } catch (error) {

      clearSession();

      loginButton.textContent = 'LOGIN';

      console.error(
        'Session verification failed:',
        error
      );

    }

  }

  // ================================
  // LOGIN AND LOGOUT HANDLER
  // ================================

  window.handleLoginLogout =
    async function handleLoginLogout() {

      if (signingOut) return;

      if (!authenticated) {

        window.location.assign('/login.html');

        return;

      }

      signingOut = true;

      if (loginButton) {

        loginButton.textContent = 'SIGNING OUT...';

      }

      try {

        const response = await fetch(
          '/api/auth/logout',
          {

            method: 'POST',

            credentials: 'same-origin'

          }
        );

        if (!response.ok) {

          throw new Error(
            'Could not sign out. Please try again.'
          );

        }

        clearSession();

        window.location.replace('/login.html');

      } catch (error) {

        alert(error.message);

        if (loginButton) {

          loginButton.textContent = 'LOGOUT';

        }

      } finally {

        signingOut = false;

      }

    };

  // ================================
  // CHECK SESSION ON PAGE LOAD
  // ================================

  refreshLoginButton();

  // ================================
  // CHECK SESSION ON BACK NAVIGATION
  // ================================

  window.addEventListener('pageshow', (event) => {

    if (event.persisted) {

      refreshLoginButton();

    }

  });

})();
