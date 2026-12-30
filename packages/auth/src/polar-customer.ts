import type { Polar } from "@polar-sh/sdk";

interface PolarCustomerOwner {
  id: string;
  email: string;
  name: string;
}

interface EnsurePolarCustomerOptions {
  client: Polar;
  logError: (message: string) => void;
  user: PolarCustomerOwner;
}

const REQUEST_OPTIONS = { timeoutMs: 5000 };

const createOrLinkCustomer = async (client: Polar, user: PolarCustomerOwner): Promise<void> => {
  const { result } = await client.customers.list({ email: user.email }, REQUEST_OPTIONS);
  const [existing] = result.items;

  if (!existing) {
    await client.customers.create(
      { email: user.email, externalId: user.id, name: user.name },
      REQUEST_OPTIONS,
    );
    return;
  }

  if (existing.externalId === user.id) {
    return;
  }

  await client.customers.update(
    { customerUpdate: { externalId: user.id }, id: existing.id },
    REQUEST_OPTIONS,
  );
};

const ensurePolarCustomer = async ({
  client,
  logError,
  user,
}: EnsurePolarCustomerOptions): Promise<void> => {
  try {
    await createOrLinkCustomer(client, user);
  } catch (error) {
    logError(`Polar customer creation failed. ${String(error)}`);
  }
};

export { ensurePolarCustomer };
