const FALLBACK_CALLBACK_ERROR_MESSAGE = "Sign-in failed. Please try again.";

const CALLBACK_ERROR_MESSAGES = new Map([
  [
    "account_not_linked",
    "That email already has an account. Sign in the way you usually do, then link this method from settings.",
  ],
  ["signup_disabled", "No account matches that sign-in, and sign-ups are disabled on this instance."],
]);

const resolveCallbackErrorMessage = (errorCode?: string): string | undefined => {
  if (!errorCode) {
    return;
  }
  return CALLBACK_ERROR_MESSAGES.get(errorCode) ?? FALLBACK_CALLBACK_ERROR_MESSAGE;
};

export { resolveCallbackErrorMessage };
