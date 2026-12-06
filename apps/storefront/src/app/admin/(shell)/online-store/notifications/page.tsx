import NotificationsView from "./NotificationsView";

/** Notification templates page (Phase 3A). Server component renders the client view. */
export default function AdminNotificationsPage() {
  return (
    <div>
      <h1 className="text-2xl font-extrabold">Notification templates</h1>
      <p className="text-[var(--color-text-muted)] mt-1">
        Email and SMS templates rendered with Liquid. Sending is not connected yet — templates only.
      </p>
      <NotificationsView />
    </div>
  );
}
