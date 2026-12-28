import { OAuth2, OAuthGrantType, type ISSOFlow, type ValidatedAuthMetadata } from 'matrix-js-sdk'
import {
  discover,
  logger,
  makeClient,
  nameDevice,
  newSession,
  secureUrl,
  transport,
} from './engine-session'
import { authorize, redirectUri } from './native'
import type { Session } from './model'

// Matrix requires an HTTPS homepage and shows it on the consent page. MDR has
// no public site, so use a reserved name rather than someone else's domain.
const homepage = 'https://mdr-browser.invalid/'

export interface OAuthServer {
  baseUrl: string
  metadata: ValidatedAuthMetadata
}

/** Null means the homeserver only offers password login. */
export async function findOAuth(server: string): Promise<OAuthServer | null> {
  if (!server.trim()) throw new Error('请填写主服务器')
  const baseUrl = await discover(server)
  const client = makeClient(baseUrl)
  const [metadata, login] = await Promise.all([
    client.getAuthMetadata().catch(() => null),
    client.loginFlows().catch(() => null),
  ])
  if (metadata) {
    // Only a homeserver on this machine may use plain HTTP endpoints.
    const local = baseUrl.startsWith('http:')
    for (const key of [
      'authorization_endpoint',
      'token_endpoint',
      'registration_endpoint',
      'revocation_endpoint',
    ] as const)
      if (secureUrl(metadata[key]).protocol !== 'https:' && !local) throw new Error('服务器返回的登录地址无效')
    return { baseUrl, metadata }
  }
  if (!login) throw new Error('无法连接 Matrix 服务器，请检查地址和网络')
  const sso = login.flows.find((flow): flow is ISSOFlow => flow.type === 'm.login.sso')
  if (sso?.oauth_aware_preferred || sso?.['org.matrix.msc3824.delegated_oidc_compatibility'])
    throw new Error('暂时无法取得服务器的登录页，请稍后重试')
  if (!login.flows.some((flow) => flow.type === 'm.login.password'))
    throw new Error('此服务器只支持传统 SSO，MDR 暂不支持')
  return null
}

const fail = (text: string) => () => {
  throw new Error(text)
}

export async function oauthSession({ baseUrl, metadata }: OAuthServer, signal: AbortSignal): Promise<Session> {
  const clientId = await OAuth2.registerClient(
    metadata,
    {
      application_type: 'native',
      client_name: 'MDR Browser',
      client_uri: homepage,
      redirect_uris: [redirectUri],
      grant_types: [OAuthGrantType.AuthorizationCode, OAuthGrantType.RefreshToken],
    },
    logger,
  ).catch(fail('服务器未接受 MDR 的登录请求，请稍后重试'))
  const oauth = new OAuth2(metadata, { clientId }, logger, { fetchFn: transport })
  const state = crypto.randomUUID()
  const reply = (
    await authorize(await oauth.generateAuthorizationCodeGrantUrl(state, redirectUri, 'query'), signal)
  ).searchParams
  if (reply.get('state') !== state) throw new Error('登录请求已失效，请重新登录')
  if (reply.get('error') === 'access_denied') throw new Error('已取消登录')
  const code = reply.get('code')
  if (!code) throw new Error('服务器未完成登录，请重试')

  const tokens = await oauth
    .completeAuthorizationCodeGrant(code, redirectUri)
    .catch(fail('未能完成登录，请检查网络后重试'))
  const { deviceId } = oauth.context
  const session = newSession({
    baseUrl,
    userId: '',
    deviceId,
    accessToken: tokens.access_token,
    oauth: { clientId, refreshToken: tokens.refresh_token },
  })
  const client = makeClient(baseUrl, session)
  try {
    const me = await client.whoami().catch(fail('未能读取账户信息，请重新登录'))
    if (!me.user_id || me.device_id !== deviceId) throw new Error('服务器返回的登录信息不完整')
    signal.throwIfAborted()
    session.userId = me.user_id
    // The server names the device after the Chrome user agent.
    await nameDevice(client)
    return session
  } catch (error) {
    // Do not leave an unused device behind on the account.
    void client.logout().catch(() => {})
    throw error
  }
}
