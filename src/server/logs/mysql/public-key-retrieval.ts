// Blocky's Go driver fetches the server's RSA key on non-TLS connections, so
// MySQL 8 setups that work for Blocky can't log in here without it. mysql2
// ignores a URL parameter when the option is also passed in code, so a URL
// that sets it keeps the final say.
export function publicKeyRetrieval(uri?: string) {
  return {
    allowPublicKeyRetrieval:
      uri && new URL(uri).searchParams.has("allowPublicKeyRetrieval")
        ? undefined
        : true,
  };
}
