import { z } from "zod";
import { BLOCKY_DNS_RECORD_TYPES } from "~/lib/constants";
import { blockyQueryName, dnsNameError } from "~/lib/dns-name";
import { blockyApiProcedure } from "~/server/api/demo";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import {
  commandSchema,
  executeCommand,
  readBlockingStatus,
} from "~/server/blocky/commands";
import { parseBlockyQueryResult } from "~/server/blocky/query";
import { readServerStatistics } from "~/server/blocky/statistics";

const targetsSchema = z.object({ serverIds: z.array(z.string()).min(1) });

export const serversRouter = createTRPCRouter({
  list: publicProcedure.query(({ ctx }) => ctx.servers.list()),
  statistics: publicProcedure
    .input(targetsSchema)
    .query(({ ctx, input }) =>
      ctx.isDemoServiceAvailable("statistics")
        ? ctx.servers.run(input.serverIds, readServerStatistics)
        : [],
    ),
  blockingStatus: blockyApiProcedure
    .input(targetsSchema)
    .query(({ ctx, input }) =>
      ctx.servers.run(input.serverIds, readBlockingStatus),
    ),
  command: blockyApiProcedure
    .input(targetsSchema.extend({ command: commandSchema }))
    .mutation(({ ctx, input }) =>
      ctx.servers.run(input.serverIds, (client) =>
        executeCommand(client, input.command),
      ),
    ),
  query: blockyApiProcedure
    .input(
      targetsSchema.extend({
        query: z
          .string()
          .superRefine((query, ctx) => {
            const message = dnsNameError(query);
            if (message) {
              ctx.addIssue(message);
            }
          })
          .transform(blockyQueryName),
        type: z.enum(BLOCKY_DNS_RECORD_TYPES),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.servers.run(input.serverIds, async (client) =>
        parseBlockyQueryResult(
          await client
            .post("api/query", {
              json: { query: input.query, type: input.type },
            })
            .json(),
        ),
      ),
    ),
});
