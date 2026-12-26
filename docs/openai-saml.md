# 用 ChemVault 账号登录 OpenAI 工作区

由 OpenAI 发起登录，ChemVault User Center 作为 SAML 2.0 身份提供方（IdP）。成员在 Codex 中选择使用 ChatGPT 登录，输入被邀请的组织邮箱，在 User Center 登录后确认向 OpenAI 分享该邮箱。生产配置已启用一条 OpenAI 连接。工作区是否强制 SSO 由 OpenAI 管理控制台单独设置。

## 先准备一名试点成员

1. 在 [OpenAI 管理控制台](https://admin.openai.com/) 选择目标租户，打开 **Access**。独立 Business 工作区由所有者进入 **Workspace settings → Identity & access → Identity & provisioning**。若设置只读，由租户全局管理员管理已有连接。
2. 确认工作区、域名归属和现有账号的影响。在 OpenAI 验证 `chemvault.science` 时，使用该向导生成的 DNS TXT 记录。保留管理员登录会话和备用恢复方式。
3. 在 **Set up SSO → Custom SAML** 取得同一连接的 ACS URL 和 SP Entity ID / Audience。先保留 **Optional**。不要用其他连接的参数。按照 [OpenAI SSO 配置说明](https://help.openai.com/en/articles/9534785-single-sign-on-sso-setup-for-openai-products) 核对字段。
4. 在 OpenAI 用成员实际持有的 `@chemvault.science` 邮箱邀请成员并分配可使用 Codex 的席位。先核实已有 OpenAI 账号的邮箱。修改 SAML 声明不会迁移账号、聊天或工作区成员资格。参考 [Business 访问说明](https://help.openai.com/en/articles/11489188-setting-up-single-sign-on-sso-for-chatgpt-business)。

## ChemVault 配置

生产环境使用 Cloudflare Pages Functions、`nodejs_compat` 和现有 User Center 的 D1 绑定 `DB`。在确认目标数据库已应用既有迁移后，单独应用 [015_openai_saml.sql](../db/migrations/015_openai_saml.sql)。该迁移可重复执行，会创建请求表、邮箱变更撤权触发器和权限定义，初始不向任何人授权。勿用完整 schema 或全量旧迁移覆盖现有数据库。

| 变量 | 用途 |
|---|---|
| `SAML_OPENAI_ENABLED` | 生产值为 `"true"`，只在 `user.chemvault.science` 提供服务。关闭时设为 `"false"` 并重新部署。 |
| `SAML_OPENAI_ACS_URL` | OpenAI 显示的完整 HTTPS 回调地址，保留路径、大小写、尾斜杠及查询参数。 |
| `SAML_OPENAI_SP_ENTITY_ID` | OpenAI 显示的 Audience / Entity ID，逐字复制，可为 URN。 |
| `SAML_IDP_PRIVATE_KEY` | 生产 Pages Secret，专用 RSA PKCS#8 PEM，头为 `BEGIN PRIVATE KEY`。 |
| `SAML_IDP_CERTIFICATE` | 与私钥匹配的有效 X.509 PEM 叶证书，头为 `BEGIN CERTIFICATE`。该证书会在元数据中公开。 |
| `SAML_OPENAI_EMAIL_ATTRIBUTE` | 默认 `email`。如向导要求其他属性名称，设为该名称，只发送一个邮箱属性。 |
| `SAML_OPENAI_SP_CERTIFICATE` | 可选。若 OpenAI 提供用于签署登录请求的 RSA X.509 公钥证书，在这里配置。设置后仅接受该证书验证通过的 RSA-SHA256 HTTP-Redirect。未启用签名请求时应彻底省略该变量。 |

使用单独的签名密钥，RSA 至少 2048 位。由受控密钥管理流程生成，按 PEM 导入，支持真实换行或字面量 `\n`。不要复用站点 TLS、会话 JWT、Mail 或其他服务密钥。私钥仅保存在受控密钥存储及生产 Pages Secret 中。不得放在前端、仓库、工单、聊天、测试文件或预览部署中。准备好证书更新和失效撤回计划。

### OpenAI 向导要填的值

| 字段 | 代码定义的生产值 |
|---|---|
| IdP Metadata URL | `https://user.chemvault.science/saml/openai/metadata` |
| IdP Entity ID / Issuer | `https://user.chemvault.science/saml/openai/metadata` |
| IdP SSO URL | `https://user.chemvault.science/saml/openai/sso` |
| 签名证书 | `SAML_IDP_CERTIFICATE` 的公开证书，手动模式使用 |
| NameID | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`，与邮箱属性值相同 |

启用并部署后优先让向导读取 Metadata URL。元数据可在只有证书、尚未填入 ACS 和 SP Entity ID 时提供。启用前或在非正式域名访问会得到 404。SSO URL 只接受 OpenAI 发来的 AuthnRequest，直接打开不能登录。`/saml/openai/continue` 是内部确认页。

## 用户资格和管理员操作

- 在 User Center 绑定并验证实际的组织邮箱。已有绑定的普通账号可在 `/onboarding/mail?verify=1` 复核当前邮箱。该操作使用既有 ChemVault Mail 验证服务，不会向 OpenAI 传输密码。原生 Mail 账户需有匹配的邮箱身份。注册时填写地址、手工添加邮箱或普通账号的自动关联均不足以开通。
- 管理员在 **Users → 目标用户 → Direct permissions → OpenAI Codex SSO** 核对授权邮箱，开启并保存。新版界面中的权限页叫 **Page permissions**。该权限为 `codex.access`，所有者和超级管理员也要逐人授权。角色拒绝、账号停用、缺少唯一有效邮箱或邮箱状态不符都会阻止签发。状态以 User Center 已同步的数据为准。
- 换绑、删除邮箱或更换关联的 Mail 主体会清除旧的允许记录。停用成员时撤销此权限，并在 OpenAI 单独撤销成员资格和已有会话。该实现不负责 SCIM、SAML 单点登出或回收 OpenAI 已发出的会话。
- User Center 确认页会显示实际共享的邮箱。多次并行发起登录时，当前浏览器只保留最后一条待确认流程。重新从 OpenAI 发起即可。

## 验收与恢复

1. 本地使用 Node.js 22.19+ 或 Node.js 24，运行 `npm ci`、`npm test` 和 `npm run build`。`npm test -- tests/saml-pages.test.ts` 单独运行 Wrangler 打包、临时 D1、workerd 和模拟 SAML 服务提供方的往返测试。只使用临时测试签名材料。
2. 发布后检查元数据的 Issuer、SSO URL 和证书指纹。先在隐私窗口完成向导测试，再通过 Codex 的 ChatGPT 登录确认目标工作区、邮箱和席位。撤销测试成员权限并重新发起请求，确认没有新响应。恢复授权后复测。
3. 确认管理员恢复途径、外部成员、其他共享此连接的产品和 MFA 策略。当前实现使用已有 User Center 会话，不新增 MFA，也不声明特定认证强度。只有验证通过后才考虑对指定工作区开启 **Required**。
4. 如需撤回，先在已登录的 OpenAI 管理会话中将目标策略恢复到之前可用的设置，确认替代登录方式有效，再关闭 ChemVault 开关并重新发布。证书轮换需与 OpenAI 同步安排，当前只配置一套 IdP 签名材料。

### 互操作边界与排查

默认接收未签名的 HTTP-Redirect 或 HTTP-POST。启用 SP 证书后会强制校验 Redirect 签名。仅向配置的 ACS POST 未加密、分别签名的 Response 和 Assertion，使用 RSA-SHA256 和独占 XML 规范化。拒绝未支持的 XML 签名 POST 请求、ForceAuthn、被动登录以及无法保证的认证上下文。未验证真实租户的请求格式前，应保留可选登录。

| 现象 | 先检查 |
|---|---|
| 400 | 是否从 OpenAI 发起、Issuer 和 ACS 是否精确匹配、请求签名模式、认证上下文和时间偏差。 |
| 403 | 个人授权、角色拒绝、邮箱归属、账号状态、同源用户确认和浏览器 Cookie。 |
| 409 / 410 | 请求已使用、过期或被新的登录流程取代。不要重发旧表单。 |
| 503 | 证书有效期、RSA 位数、PEM 格式、公私钥匹配、启用开关及工作区参数。 |

登录请求最多允许过去 5 分钟、未来 2 分钟。请求 ID 保留 10 分钟防重放，断言有效期 3 分钟。签发时立即清除 RelayState。废弃请求在后续新登录时清理。审计日志记录 `saml.openai.issued` 和资格被拒的 `saml.openai.denied`。签发成功仅表示 ChemVault 已生成响应。排查请保留时间和状态码，勿转发原始请求、响应、Cookie 或密钥。
