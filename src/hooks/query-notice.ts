import { toast } from "sonner";

export function createQueryNotice() {
  let active: ReturnType<typeof toast.error> | undefined;

  function dismiss() {
    if (active !== undefined) {
      toast.dismiss(active);
      active = undefined;
    }
  }

  function show(
    title: string,
    description: string | undefined,
    retry: () => void,
  ) {
    const id = toast.error(title, {
      description,
      action: {
        label: "Retry",
        onClick: () => {
          if (active === id) {
            active = undefined;
            retry();
          }
        },
      },
    });
    active = id;
  }

  return { dismiss, show };
}
