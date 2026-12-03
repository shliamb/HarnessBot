/** Minimal local surface of the client primitives this bundle renders. */
declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { ReactElement, ReactNode } from 'react'

  export function Button(props: {
    readonly children?: ReactNode
    readonly variant?: 'primary' | 'outline' | 'ghost'
    readonly size?: 'sm' | 'md'
    readonly disabled?: boolean
    readonly type?: 'button' | 'submit'
    readonly onClick?: () => void
  }): ReactElement

  export function SettingsSecretField(props: {
    readonly id: string
    readonly label: string
    readonly hint: string
    readonly text: string
    readonly configured: boolean
    readonly stateLabel: string
    readonly disabled: boolean
    readonly onEdit: (text: string) => void
  }): ReactElement

  export function SettingsValueField(props: {
    readonly id: string
    readonly label: string
    readonly hint?: string
    readonly text: string
    readonly overridden: boolean
    readonly invalid: boolean
    readonly overriddenLabel: string
    readonly resetLabel: string
    readonly invalidLabel: string
    readonly disabled: boolean
    readonly numeric?: boolean
    readonly placeholder?: string
    readonly onEdit: (text: string) => void
    readonly onReset: () => void
  }): ReactElement
}
