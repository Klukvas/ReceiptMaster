interface ErrorAlertProps {
  message: string;
}

export const ErrorAlert = ({ message }: ErrorAlertProps) => (
  <div
    role="alert"
    className="rounded-md bg-[var(--color-danger-light)] border border-[var(--color-danger-light)] p-4"
  >
    <div className="text-sm text-danger-base">{message}</div>
  </div>
);
