import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { checkout, polar, portal } from "@polar-sh/better-auth";
import type { Polar } from "@polar-sh/sdk";
import type { BetterAuthPlugin } from "better-auth";
import { ensurePolarCustomer } from "../polar-customer";

const CHECKOUT_PATH = "/checkout";

interface BillingOptions {
  client: Polar;
  logError: (message: string) => void;
  successUrl: string;
}

const billing = ({ client, logError, successUrl }: BillingOptions) => {
  const plugin = polar({
    client,
    createCustomerOnSignUp: true,
    use: [checkout({ successUrl }), portal()],
  });
  const { user: userHooks } = plugin.init().options.databaseHooks;

  return {
    ...plugin,
    hooks: {
      before: [
        {
          handler: createAuthMiddleware(async (context) => {
            const session = await getSessionFromCtx(context);
            if (session) {
              await ensurePolarCustomer({ client, logError, user: session.user });
            }
          }),
          matcher: ({ path }) => path === CHECKOUT_PATH,
        },
      ],
    },
    init: () => ({
      options: {
        databaseHooks: {
          user: {
            ...userHooks,
            create: { after: (user) => ensurePolarCustomer({ client, logError, user }) },
          },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
};

export { billing };
