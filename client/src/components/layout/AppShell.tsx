import React from 'react'

type ShellProps = {
  className?: string
  children: React.ReactNode
}

function joinClass(...parts: Array<string | undefined | false>) {
  return parts.filter(Boolean).join(' ')
}

export function AppShell({ className, children }: ShellProps) {
  return <div className={joinClass('app-shell', className)}>{children}</div>
}

export function AppShellHeader({ className, children }: ShellProps) {
  return <header className={joinClass('app-shell-header', className)}>{children}</header>
}

export function AppShellBody({ className, children }: ShellProps) {
  return <div className={joinClass('app-shell-body', className)}>{children}</div>
}

type SplitWorkbenchProps = ShellProps & {
  stackOnLaptop?: boolean
  keepRow?: boolean
}

export function SplitWorkbench({ className, children, stackOnLaptop, keepRow }: SplitWorkbenchProps) {
  return (
    <main
      className={joinClass(
        'split-workbench',
        stackOnLaptop && 'split-workbench--stack-laptop',
        keepRow && 'split-workbench--keep-row',
        className,
      )}
    >
      {children}
    </main>
  )
}

export function MainCanvasPane({ className, children }: ShellProps) {
  return <section className={joinClass('main-canvas-pane', className)}>{children}</section>
}

export function SidePanelPane({ className, children }: ShellProps) {
  return <aside className={joinClass('side-panel-pane', className)}>{children}</aside>
}

export function ScrollRegion({ className, children }: ShellProps) {
  return <div className={joinClass('scroll-region', className)}>{children}</div>
}
