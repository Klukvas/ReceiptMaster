# ReceiptMaster monitoring

**Last Updated:** 2026-12-22

## Telegram setup

1. In Telegram, open @BotFather and use `/newbot` to create a dedicated operator bot. Keep its token private and separate from the tenant notification bot.
2. Start a private chat with the bot or add it to a restricted operator group. Send a command to the bot. Use the Telegram Bot API `getUpdates` method from a trusted client and copy `message.chat.id` for that chat, including any minus sign. Keep the token and request URL out of logs, browser history and tickets.
3. Set `OPS_TELEGRAM_BOT_TOKEN` and `OPS_TELEGRAM_CHAT_ID` in the server environment and restart the backend with the updated environment. Either value missing or blank disables delivery.
4. Verify the destination with a test message via the bot API. Check backend logs for delivery warnings if alerts stop.

## Reading alerts

Messages contain a category, an identifier where available and, for payment alerts, the plan when known. Creem alerts use the local subscription row ID when available, otherwise `webhook`. A signed body without a valid event envelope uses `envelope`. External Creem IDs, customer details, payment payloads, document contents and exception text stay out of Telegram.

| Category | Meaning and response |
| --- | --- |
| `webhook_failed` | Processing a verified Creem event failed. Use the alert time and the local row ID, if available, to check the logs for a successful retry. |
| `webhook_malformed` | A signed invalid envelope returned HTTP 400. A malformed object inside a valid event was acknowledged with HTTP 200. Inspect the delivery and reconcile manually. Invalid signatures do not trigger alerts. |
| `payment_unapplied` | The product was unknown or the local subscription row was missing. Check the product mapping and local subscription before reconciling access. |
| `pdf_failed` | The worker or outbox recorded terminal failure after generation or replacement stopped. Inspect the receipt ID and worker logs before retrying. A failed replacement leaves the current PDF available. |
| `public_pdf_failed` | Anonymous preparation or rendering failed. Check renderer availability. No request or document details are sent. |

Use the [growth funnel report](reports/growth-funnel.psql) to see newly paying users. Telegram sends no notification when a user starts paying.

Delivery is best effort with a five-second timeout and no retry. Each process suppresses repeat attempts for the same category and ID for five minutes (category alone for anonymous failures), stores at most 512 keys and allows ten attempts per category in a rolling minute. Failed attempts count. Restarting clears both limits.

## External uptime

Create an HTTPS monitor in UptimeRobot or Better Stack for `https://receiptmaster.org/api/v1/health`. Send a GET every five minutes and require HTTP 200. Assign an operator alert contact independent of the backend, enable outage and recovery notifications, and send a test notification to confirm receipt.

Treat a timeout or HTTP 503 as an outage. On a 503, inspect the health response for the failing database, Redis or configured S3 check. The health endpoint does not test Telegram delivery.
