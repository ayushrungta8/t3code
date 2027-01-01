# Vault

Keep passwords, API keys and other secrets on your T3 Code server, manage them from any device, and let agents use them by name without pasting values into chat.

## Set up

The vault is a KeePassXC database, so the **T3 Code server machine** needs `keepassxc-cli`:

- Debian or Ubuntu: `sudo apt install keepassxc`
- macOS: `brew install --cask keepassxc`

Open **Vault** from the sidebar or command palette, or from **Settings** on mobile, and choose a PIN of 6 to 12 digits. Each environment has its own vault and PIN.

## What the PIN protects

**The PIN protects this screen. It doesn't stop anyone who can run commands as the server's user, including agents with full access: they can read the vault and its key directly.**

The server unlocks the vault with a key file, not with your PIN. That is how agents can use secrets while you are away.

The screen locks after 5 minutes without activity and when you leave it. Repeated wrong PINs lock it for a while, and the wait grows each time.

To change the PIN, unlock the vault and choose **Change PIN** from its menu. If you forgot it, run this on the server as the user that runs T3 Code:

```bash
t3 vault reset-pin
```

Your secrets stay as they are.

## How agents use it

- **Saving:** an agent asks you first. You type the value in a private card, or approve a file the agent already has.
- **Using:** an agent can use a secret in the projects you assigned to it. In any other project it asks first, and your approval covers that one use.
- **Values:** the agent gets the path of a private temporary file, not the value. Its commands can read that file for about 24 hours.

Agents see the names of secrets, so don't put anything private in a name.

## Back up and restore

You need two files, and each is useless without the other. **Keep the copies in different places**: anyone who has both can read every secret. If you lose the key file, the vault can't be opened by anyone.

| File  | Default location                       |
| ----- | -------------------------------------- |
| Vault | `~/.t3/userdata/vault/vault.kdbx`      |
| Key   | `~/.t3/userdata/secrets/vault-key.bin` |

Copy the key once. Copy the vault again whenever your secrets change; it is safe to copy while T3 Code is running.

To restore, stop T3 Code, put both files back, and make them private:

```bash
mkdir -p ~/.t3/userdata/vault ~/.t3/userdata/secrets
chmod 700 ~/.t3/userdata/vault ~/.t3/userdata/secrets
cp /path/to/vault-backup/vault.kdbx ~/.t3/userdata/vault/
cp /path/to/key-backup/vault-key.bin ~/.t3/userdata/secrets/
chmod 600 ~/.t3/userdata/vault/vault.kdbx ~/.t3/userdata/secrets/vault-key.bin
```

Start T3 Code and open the vault. On a new machine you choose a new PIN.

To check a backup without touching T3 Code:

```bash
keepassxc-cli ls --no-password --key-file /path/to/key-backup/vault-key.bin /path/to/vault-backup/vault.kdbx
```

You can also open the vault in the KeePassXC app with the key file and no password.
