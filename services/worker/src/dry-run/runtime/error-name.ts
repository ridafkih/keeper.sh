const errorNameOf = (error: unknown): string => {
  if (error instanceof Error) {
    return error.name;
  }
  return "NonError";
};

export { errorNameOf };
