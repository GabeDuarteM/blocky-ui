"use client";

import { Check } from "lucide-react";
import { useCallback } from "react";
import {
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "~/components/ui/command";
import { Skeleton } from "~/components/ui/skeleton";
import type {
  FilterSuggestions,
  FilterValue,
} from "~/hooks/use-filter-suggestions";
import { formatCount } from "~/hooks/use-filter-suggestions";
import { cn } from "~/lib/utils";

interface FilterSelectProps {
  value: FilterValue;
  suggestions: FilterSuggestions;
  onSelect: (type: "domain" | "client", value: string) => void;
}

export function FilterSelect({
  value,
  suggestions,
  onSelect,
}: FilterSelectProps) {
  const { domains, clients } = suggestions;
  const selectDomain = useCallback(
    (item: string) => onSelect("domain", item.slice("domain:".length)),
    [onSelect],
  );
  const selectClient = useCallback(
    (item: string) => onSelect("client", item.slice("client:".length)),
    [onSelect],
  );

  if (suggestions.isLoading) {
    return (
      <>
        <CommandList aria-busy />
        <div role="status" className="sr-only">
          Searching...
        </div>
        <div aria-hidden="true" className="p-1">
          {["w-1/2", "w-2/3", "w-1/3"].map((width) => (
            <div
              key={width}
              className="flex h-8 items-center justify-between pr-2 pl-10"
            >
              <Skeleton className={cn("h-4", width)} />
              <Skeleton className="h-3 w-8" />
            </div>
          ))}
        </div>
      </>
    );
  }

  return (
    <CommandList>
      <CommandEmpty>No results found.</CommandEmpty>
      {domains.length > 0 ? (
        <CommandGroup heading="Domains">
          {domains.map((domain) => (
            <CommandItem
              key={`domain:${domain.domain}`}
              value={`domain:${domain.domain}`}
              onSelect={selectDomain}
            >
              <Check
                className={cn(
                  "mr-2 h-4 w-4",
                  value?.type === "domain" && value.value === domain.domain
                    ? "opacity-100"
                    : "opacity-0",
                )}
              />
              <span className="flex-1 truncate">{domain.domain}</span>
              <span className="ml-2 text-xs text-muted-foreground">
                {formatCount(domain.count)}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      ) : null}
      {clients.length > 0 ? (
        <CommandGroup heading="Clients">
          {clients.map((client) => (
            <CommandItem
              key={`client:${client.client}`}
              value={`client:${client.client}`}
              onSelect={selectClient}
            >
              <Check
                className={cn(
                  "mr-2 h-4 w-4",
                  value?.type === "client" && value.value === client.client
                    ? "opacity-100"
                    : "opacity-0",
                )}
              />
              <span className="flex-1 truncate">{client.client}</span>
              <span className="ml-2 text-xs text-muted-foreground">
                {formatCount(client.count)}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      ) : null}
    </CommandList>
  );
}
