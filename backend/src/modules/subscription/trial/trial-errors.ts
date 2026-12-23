import { ApiErrorResponse } from "../../../common/errors/ApiError";

export const TrialErrors = {
  /** The account already had a trial, has or had a paid subscription, or is on a paid plan. */
  TRIAL_NOT_ELIGIBLE: () =>
    new ApiErrorResponse(
      "This account cannot start a trial",
      "TRIAL_NOT_ELIGIBLE",
      409,
    ),
  /** Trials are switched off or a limit is reached; the account stays on its plan. */
  TRIAL_UNAVAILABLE: () =>
    new ApiErrorResponse(
      "The trial is not available right now",
      "TRIAL_UNAVAILABLE",
      409,
    ),
};
