/**
 * Ready-made account section for any game: shows the player's name and lets
 * them rename, claim their guest account, log in or log out.
 *
 * @example
 * const account = new AccountWidget(identity());
 * ui.panel('account', { title: 'Account', w: 380 }, () => account.draw(ui));
 */
export class AccountWidget {
  /** @param {import('../net/identity.js').Identity} identity */
  constructor(identity) {
    this.identity = identity;
    /** @type {'view'|'rename'|'claim'|'login'} */
    this.mode = 'view';
    this.name = '';
    this.username = '';
    this.password = '';
    this.password2 = '';
    this.busy = false;
    this.message = '';
    this.error = false;
    if (!identity.account) identity.me().catch((e) => this._fail(e));
  }

  _fail(e) { this.busy = false; this.error = true; this.message = e.message || String(e); }

  async _run(fn, ok) {
    if (this.busy) return;
    this.busy = true; this.message = ''; this.error = false;
    try {
      await fn();
      this.busy = false; this.mode = 'view'; this.message = ok; this.password = this.password2 = '';
    } catch (e) { this._fail(e); }
  }

  /** @param {import('./ui.js').UI} ui */
  draw(ui) {
    const acc = this.identity.account;
    const C = ui.theme.colors;
    if (!acc) { ui.label('Loading account…', { dim: true }); return; }
    ui.label(acc.name, { size: ui.theme.fontSize * 1.25, weight: 700 });
    ui.label(acc.claimed ? `Account: ${acc.username}` : 'Guest account (this browser only)', { dim: true, size: ui.theme.fontSize * 0.85 });
    ui.space(4);

    if (this.mode === 'view') {
      ui.row(2, () => {
        if (ui.button('Rename', { id: 'acc-rename' })) { this.mode = 'rename'; this.name = acc.name; this.message = ''; }
        if (acc.claimed) {
          if (ui.button('Log out', { id: 'acc-logout' })) this._run(() => this.identity.logout(), 'Logged out. You are now a new guest.');
        } else if (ui.button('Claim', { id: 'acc-claim', primary: true })) { this.mode = 'claim'; this.message = ''; }
      });
      if (ui.button('Log in to an existing account', { id: 'acc-login' })) { this.mode = 'login'; this.message = ''; }
    } else if (this.mode === 'rename') {
      this.name = ui.textField('acc-name', this.name, { placeholder: 'Display name', maxLength: 20 });
      ui.row(2, () => {
        if (ui.button('Cancel', { id: 'acc-cancel' })) this.mode = 'view';
        if (ui.button(this.busy ? 'Saving…' : 'Save', { id: 'acc-save', primary: true }) || ui.submitted === 'acc-name') {
          this._run(() => this.identity.rename(this.name), 'Name updated.');
        }
      });
    } else {
      const claiming = this.mode === 'claim';
      ui.label(claiming ? 'Choose a username and password to keep this account and use it on other devices.'
        : 'Your current guest progress stays with the guest account on this browser.', { dim: true, size: ui.theme.fontSize * 0.85 });
      this.username = ui.textField('acc-user', this.username, { placeholder: 'Username', maxLength: 20, autocomplete: 'username' });
      this.password = ui.textField('acc-pass', this.password, { placeholder: 'Password', password: true, autocomplete: claiming ? 'new-password' : 'current-password' });
      if (claiming) this.password2 = ui.textField('acc-pass2', this.password2, { placeholder: 'Repeat password', password: true, autocomplete: 'new-password' });
      ui.row(2, () => {
        if (ui.button('Cancel', { id: 'acc-cancel' })) { this.mode = 'view'; this.message = ''; }
        const go = ui.button(this.busy ? 'Working…' : claiming ? 'Claim' : 'Log in', { id: 'acc-go', primary: true })
          || ui.submitted === 'acc-pass' || ui.submitted === 'acc-pass2';
        if (go) {
          if (this.password.length < 6) this._fail(new Error('Password must be at least 6 characters.'));
          else if (claiming && this.password !== this.password2) this._fail(new Error('Passwords do not match.'));
          else if (claiming) this._run(() => this.identity.claim(this.username, this.password), 'Account claimed!');
          else this._run(() => this.identity.login(this.username, this.password), 'Logged in.');
        }
      });
    }
    if (this.message) ui.label(this.message, { color: this.error ? C.danger : C.success, size: ui.theme.fontSize * 0.85 });
  }
}
