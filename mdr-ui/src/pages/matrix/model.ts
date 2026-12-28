/** UI model. Content is untrusted, plain text only. Never render as HTML. */
export interface RoomInfo {
  id: string
  name: string
  preview: string
  time: number // Unix milliseconds
  unread: number
  mentions: number
  encrypted: boolean
  direct: boolean
  invite: boolean
  members: number
  typing: string // comma-separated display names, empty if none
  avatar?: string // mxc://... only, resolve via MatrixEngine.avatar()
}

export interface Message {
  id: string
  sender: string // Matrix user ID
  name: string // display name
  avatar?: string // mxc://... only, like RoomInfo.avatar
  body: string
  time: number // Unix milliseconds
  mine: boolean
  encrypted: boolean
  edited: boolean
  canEdit?: boolean
  canRedact?: boolean
  notice: boolean
  status: 'sending' | 'failed' | 'sent' | 'read' | 'locked' | 'deleted'
  reply?: { id: string; name: string; body: string }
  reactions: { emoji: string; count: number; mine: boolean }[]
  file?: {
    name: string
    type: string
    size: number
    key: string // mxc://... address, empty until uploaded
    width?: number
    height?: number
    local?: File // still on its way to the server
  }
}

/** Stored only in the native protected credential store. */
export interface Session {
  baseUrl: string
  userId: string
  deviceId: string
  accessToken: string
  storageKey: string
  database: string
  /** Present for browser sign-in. Access tokens then expire within minutes. */
  oauth?: { clientId: string; refreshToken?: string }
}
