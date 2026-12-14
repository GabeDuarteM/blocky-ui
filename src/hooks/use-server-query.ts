"use client";

import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useDashboardServers } from "~/components/dashboard/server-context";
import type { RouterInputs, RouterOutputs } from "~/trpc/react";
import { useTRPC } from "~/trpc/react";
import { createQueryNotice } from "./query-notice";

type Query = RouterInputs["servers"]["query"];
type Results = RouterOutputs["servers"]["query"];

export function useServerQuery() {
  const trpc = useTRPC();
  const dashboard = useDashboardServers();
  const mutation = useMutation(trpc.servers.query.mutationOptions());
  const [notice] = useState(createQueryNotice);
  const pending = useRef<boolean>(false);
  const [results, setResults] = useState<Results>([]);
  const [names, setNames] = useState<Record<string, string>>({});

  async function request(input: Query) {
    if (pending.current) {
      return;
    }

    pending.current = true;

    try {
      const next = await mutation.mutateAsync(input);

      setResults((previous) => {
        const updated = new Map(
          next.map((result) => [result.serverId, result]),
        );

        return previous.length
          ? previous.map((result) => updated.get(result.serverId) ?? result)
          : next;
      });

      const failed = next.filter((result) => !result.success);

      if (failed.length) {
        notice.show(
          "Some DNS queries failed",
          `${input.query} (${input.type})`,
          () =>
            request({
              ...input,
              serverIds: failed.map((result) => result.serverId),
            }),
        );
      }
    } catch (error) {
      notice.show(
        "Query failed",
        error instanceof Error ? error.message : undefined,
        () => request(input),
      );
    } finally {
      pending.current = false;
    }
  }

  function execute(input: Omit<Query, "serverIds">) {
    if (pending.current) {
      return;
    }

    notice.dismiss();
    setResults([]);
    setNames(
      Object.fromEntries(
        dashboard.servers.map((server) => [server.id, server.name]),
      ),
    );

    request({ ...input, serverIds: dashboard.selection.selected("query") });
  }

  return {
    execute,
    results,
    names,
    isPending: mutation.isPending,
    pendingServerIds: mutation.isPending
      ? (mutation.variables?.serverIds ?? [])
      : [],
  };
}
