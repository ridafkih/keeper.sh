import { HTTP_STATUS } from "@keeper.sh/constants";

class SeriesRequestError extends Error {
  override name = "SeriesRequestError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const isRefusedRequest = (error: unknown): boolean =>
  error instanceof SeriesRequestError && error.status < HTTP_STATUS.INTERNAL_SERVER_ERROR;

const isMissingEvent = (error: unknown): boolean =>
  error instanceof SeriesRequestError
  && (error.status === HTTP_STATUS.NOT_FOUND || error.status === HTTP_STATUS.GONE);

export { isMissingEvent, isRefusedRequest, SeriesRequestError };
