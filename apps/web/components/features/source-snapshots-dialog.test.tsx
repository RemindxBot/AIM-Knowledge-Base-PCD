import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import enMessages from "@/messages/en-US.json";
import zhMessages from "@/messages/zh-CN.json";
import { SourceSnapshotsDialog } from "./source-snapshots-dialog";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    children,
  }: {
    open?: boolean;
    children: React.ReactNode;
  }) => (open ? <div data-dialog="open">{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => (
    <section>{children}</section>
  ),
  DialogDescription: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <header>{children}</header>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
}));

describe("SourceSnapshotsDialog", () => {
  it("renders create snapshot controls and localized zh-CN copy", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider
        locale="zh-CN"
        timeZone="Asia/Shanghai"
        messages={zhMessages}
      >
        <SourceSnapshotsDialog
          sourceId="src-1"
          sourceName="红宝书"
          currentDocumentCount={3}
          open
          onOpenChange={vi.fn()}
          onSourceUpdated={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    expect(html).toContain("管理快照 · 红宝书");
    expect(html).toContain("创建新快照");
    expect(html).toContain("包含向量数据");
    expect(html).toContain("创建快照");
  });

  it("keeps zh-CN and en-US SourceSnapshots i18n keys in sync", () => {
    const zhKeys = Object.keys(zhMessages.SourceSnapshots).sort();
    const enKeys = Object.keys(enMessages.SourceSnapshots).sort();
    expect(zhKeys).toEqual(enKeys);
  });
});
