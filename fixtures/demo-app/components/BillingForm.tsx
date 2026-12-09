"use client";
import * as Select from "@radix-ui/react-select";
import * as Switch from "@radix-ui/react-switch";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FieldError } from "./FieldError";
import { fieldProps, useSubmit } from "./useSubmit";

/** Radix Select + Switch; choosing "Company" reveals company name and INN (checked by the server). */
export function BillingForm() {
  const router = useRouter();
  const { errors, general, busy, send } = useSubmit();
  const [type, setType] = useState("");
  const [emailInvoices, setEmailInvoices] = useState(false);
  const [saved, setSaved] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const d = new FormData(e.currentTarget);
        const body = { customerType: type, companyName: d.get("companyName"), inn: d.get("inn"), emailInvoices };
        if (await send("/api/billing", "PUT", body)) {
          setSaved(type === "company" ? `Saved: company ${d.get("companyName")}, INN ${d.get("inn")}` : "Saved: individual");
          router.refresh();
        }
      }}
    >
      <label id="customerType-label">Customer type</label>
      <Select.Root value={type} onValueChange={setType} required>
        <Select.Trigger className="select-trigger" aria-labelledby="customerType-label" {...fieldProps("customerType", errors)}>
          <Select.Value placeholder="Choose…" />
          <Select.Icon>▾</Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content className="select-content" position="popper">
            <Select.Viewport>
              <Select.Item className="select-item" value="individual">
                <Select.ItemText>Individual</Select.ItemText>
              </Select.Item>
              <Select.Item className="select-item" value="company">
                <Select.ItemText>Company</Select.ItemText>
              </Select.Item>
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      <FieldError name="customerType" errors={errors} />
      {type === "company" && (
        <>
          <label>
            Company name
            <input name="companyName" required maxLength={100} {...fieldProps("companyName", errors)} />
          </label>
          <FieldError name="companyName" errors={errors} />
          <label>
            INN
            <input name="inn" required inputMode="numeric" pattern="\d{10}" title="10 digits" {...fieldProps("inn", errors)} />
          </label>
          <FieldError name="inn" errors={errors} />
        </>
      )}
      <label id="emailInvoices-label">Email invoices</label>
      <Switch.Root className="switch" checked={emailInvoices} onCheckedChange={setEmailInvoices} aria-labelledby="emailInvoices-label">
        <Switch.Thumb className="switch-thumb" />
      </Switch.Root>
      {general && <p role="alert">{general}</p>}
      {saved && <p role="status">{saved}</p>}
      <button type="submit" disabled={busy}>
        Save billing profile
      </button>
    </form>
  );
}
