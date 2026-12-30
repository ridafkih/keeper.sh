import { APIError } from "better-auth/api";

const SIGN_UP_DISABLED_CODE = "SIGN_UP_DISABLED";
const SIGN_UP_DISABLED_MESSAGE = "Sign-ups are disabled on this instance";

const EMAIL_SIGN_UP_PATH = "/sign-up/email";
const USERNAME_SIGN_UP_PATH = "/username-only/sign-up";

const SIGN_UP_PATHS = new Set([EMAIL_SIGN_UP_PATH, USERNAME_SIGN_UP_PATH]);

const isSignUpPath = (path: string): boolean => SIGN_UP_PATHS.has(path);

const createSignUpDisabledError = (): APIError =>
  new APIError("FORBIDDEN", {
    code: SIGN_UP_DISABLED_CODE,
    message: SIGN_UP_DISABLED_MESSAGE,
  });

export {
  EMAIL_SIGN_UP_PATH,
  USERNAME_SIGN_UP_PATH,
  createSignUpDisabledError,
  isSignUpPath,
};
