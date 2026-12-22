export function redirectOnUnauthorized<
  Args extends unknown[],
  Result extends { status: number },
>(
  fetchImpl: (...args: Args) => Promise<Result>,
  navigate: (path: string) => void,
) {
  return async (...args: Args) => {
    const response = await fetchImpl(...args);
    if (response.status === 401) {
      navigate("/login");
    }
    return response;
  };
}
