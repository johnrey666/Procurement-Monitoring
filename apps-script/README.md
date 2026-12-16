# Cloud email reminders (Google Apps Script)

This optional setup sends daily alert emails even when the desktop is off. It syncs only the current alerts and recipient address to a private Google Sheet; it does not sync full inventory, suppliers, costs, or movement history. Email is sent by the Google account that owns the Apps Script project.

## Set up the cloud sender

1. Sign in to the Google account that should send the reminders, then create a project at [script.google.com](https://script.google.com).
2. In **Project Settings**, set the time zone to your local time zone.
3. Replace the editor contents with [`Code.gs`](./Code.gs), save, and choose `setup` in the function list and click **Run**. Approve the requested Sheets, trigger, and email permissions.
4. Open **Executions** (or the run's log) and copy the `SYNC_TOKEN` value. Keep it private.
5. Choose **Deploy → New deployment → Web app**, select **Execute as me**, and allow access to **Anyone**. Deploy and copy the `/exec` URL.
6. In Procurement Monitoring → **Inventory settings → Cloud email reminders**, enter that URL and token, then save. Keep the desktop app open and online until it reports the first sync succeeded.
7. Save a notification recipient in Inventory settings. The script sends only when the latest synced alert list is non-empty.

The web app endpoint is publicly reachable, but each sync requires the randomly generated token. The desktop app encrypts the saved token with Windows secure storage. Do not share the token or the Google Sheet.

Google Apps Script quotas can change. Consumer Gmail accounts currently have a daily email-recipient quota; see [Google Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas).

## Disable cloud reminders

Use **Disable cloud reminders** in the desktop app settings while online. The app first clears the cloud alert snapshot, then removes the locally encrypted URL and token. If clearing fails, the app keeps the configuration so you can retry.
