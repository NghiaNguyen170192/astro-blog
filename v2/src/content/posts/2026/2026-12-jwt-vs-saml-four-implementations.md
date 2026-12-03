---
title: "JWT and SAML in practice: four ways I've seen users and systems authenticate"
date: 2026-12-03
tags: [.NET, ASP.NET Core]
excerpt: "JWTs from your own identity server, OIDC as a pluggable login, SAML 2.0 single sign-on through a national broker, and WS-Trust SAML tokens for system-to-system calls. What each one validates, where each one bites, and the seam that let one app support two protocols."
---

"JWT or SAML?" is usually asked as if it were a choice of token format. In the projects I've worked on, it was never just that: each one came with a protocol, a way of carrying the token, a trust model and its own failure modes. This post compares four implementations I've built or maintained in .NET: two with JWTs, two with SAML.

| | 1. Own identity server | 2. OIDC login provider | 3. SAML single sign-on | 4. WS-Trust system tokens |
|---|---|---|---|---|
| Who's authenticating | a user, to my API | a user, to a web app | a user, through a national broker | a *system*, on behalf of an organisation |
| Protocol | OAuth 2.0 / OpenID Connect | OpenID Connect | SAML 2.0 Web Browser SSO | WS-Trust 1.3 over SOAP |
| Token | JWT access token | JWT id token, then a cookie | signed XML assertion, then a cookie | signed SAML 2.0 assertion, holder-of-key |
| Signed with | the server's key, published as JWKS | the provider's key (JWKS) | the IdP's certificate (XML-DSig) | the STS certificate |
| Carried in | `Authorization: Bearer` header | the browser redirect, then a cookie | a browser redirect or a back-channel SOAP call | the SOAP security header |

## 1. JWTs from your own identity server

My donation API has an identity provider built on IdentityServer4 with ASP.NET Core Identity, its configuration and grants stored in PostgreSQL. A client gets a JWT access token for the scope `netcore-api` and sends it as a bearer token.

A JWT is three base64url parts: header, payload (claims) and signature. The API doesn't need to call the identity server to check a token; it validates it locally. That side isn't switched on in the repository yet (the authentication middleware is still commented out), but this is all it takes:

```csharp
services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.Authority = "https://localhost:5001";   // discovery document + signing keys (JWKS)
        options.Audience = "netcore-api";               // the token must be meant for this API
        options.TokenValidationParameters.ClockSkew = TimeSpan.FromMinutes(1);
    });
```

That one block checks the signature against keys from the discovery document, the issuer, the audience, and the expiry. It's why JWTs scale: no session store and no round trip per request. It's also why they're hard to revoke: a stolen token works until it expires, so keep access tokens short-lived (minutes, not days) and use refresh tokens for longer sessions.

Looking at this project with fresh eyes, I'd change three things, and they're worth checking in any older codebase:

- **The client uses the resource owner password grant**: the app collects the password and sends it to the token endpoint. OAuth 2.1 drops that grant. A browser or mobile client should use the **authorization code flow with PKCE**, so the password is only ever typed into the identity server.
- **IdentityServer4 is out of support.** Duende IdentityServer, OpenIddict or a hosted provider such as Entra ID are the maintained options.
- **The developer signing credential** is fine locally, but production needs a real key with a rollover plan. Tokens signed with a key that rotates without warning become invalid all at once.

## 2. OpenID Connect as a pluggable login

A case management system I maintained supports more than one identity provider. One of them is an OIDC provider, wired in the standard way: `AddOpenIdConnect` with authority, client id and secret, scopes `api1` and `offline_access`, and a cookie for the session afterwards.

Here the JWT (the id token) is **consumed once**. In `OnTokenValidated`, the app reads the claims, finds or creates the user, builds its own session and sets a session cookie. From then on requests carry the cookie, not the token. For a server-rendered web app that's the right call: cookies are `HttpOnly`, so scripts can't read them, and the server can end a session immediately.

## 3. SAML 2.0 single sign-on through a broker

The same system's main login is SAML 2.0 through a national **context handler**: a broker that federates the identity providers of many public organisations. The app trusts only the broker, and the broker trusts each organisation's IdP. Its profile is OIOSAML, a stricter version of SAML 2.0 Web Browser SSO.

```mermaid
sequenceDiagram
  participant B as Browser
  participant SP as Our app (SP)
  participant IdP as Context handler (IdP)
  B->>SP: open the app
  SP->>B: 302 to IdP with a signed AuthnRequest (Redirect binding, ID = r1)
  B->>IdP: AuthnRequest
  IdP->>B: login page, then 302 back with an artifact
  B->>SP: artifact
  SP->>IdP: signed ArtifactResolve (SOAP, back channel)
  IdP->>SP: Response with signed Assertion (InResponseTo = r1)
  SP->>B: session cookie
```

The app supports both the **Redirect binding** (the response comes back through the browser) and the **Artifact binding** (the browser only carries a short reference, and the app fetches the assertion over a signed SOAP call). Artifact is more work, but the assertion with the user's personal data never passes through the browser, and it's not limited by URL length.

What the app checks before trusting an assertion:

1. **The signature**, with the IdP's certificate from its metadata. The XML signature covers the assertion, so any edit to an attribute breaks it.
2. **`InResponseTo` matches a request this app sent.** The app keeps the id of its AuthnRequest and rejects responses to anything else, which blocks replaying someone else's response.
3. **Audience restriction**: the assertion must name this service provider.
4. **`NotBefore` and `NotOnOrAfter`**, with a small allowed clock skew.

Two things I learned the hard way:

**Privileges can be bigger than your cookie.** Authorisation arrives in the assertion as a single attribute: a base64-encoded XML document listing privilege groups per organisation, since one user can work for several. The app decodes it at login into scopes per organisation, stores them in its server-side session, and **removes the raw attribute** before creating the auth cookie. Left in, it can push the cookie past the browser's size limit, and the symptom is a login loop with no error message.

**A switch that disables signature checking must not reach production.** The SAML library has a configuration flag to skip the assertion signature check, useful against a test IdP that signs badly. In production it would let anyone who can write XML log in as anyone. Settings like that belong in code behind a development-only condition, or nowhere, not in a config file someone can flip.

## 4. WS-Trust: SAML tokens for system-to-system calls

The system also calls government SOAP services **on behalf of an organisation**, not of a user. For that it asks a security token service (STS) for a SAML token, following the OIO IDWS profile:

```csharp
var request = new RequestSecurityToken
{
    RequestType = RequestTypes.Issue,
    AppliesTo = new EndpointReference(serviceEntityId),          // which service the token is for
    TokenType = "http://docs.oasis-open.org/wss/oasis-wss-saml-token-profile-1.1#SAMLV2.0",
    KeyType = KeyTypes.Asymmetric,                               // holder-of-key
    UseKey = new UseKey(new X509SecurityToken(clientCertificate)),
};
request.Claims.Add(new RequestClaim("dk:gov:saml:attribute:CvrNumberIdentifier", false, organisationNumber));
var token = channel.Issue(request);
```

The important part is **holder-of-key**. The issued token is bound to the client's certificate, and every SOAP call is signed with that certificate's private key. A token copied from a log is useless without the key. A bearer JWT gives no such protection.

Tokens are cached per service and organisation until **60 seconds before** they expire. That's a detail worth copying for any token you request: a fresh token per call can multiply your latency, and caching right up to expiry fails requests that are in flight when the token runs out.

The modern equivalent is the OAuth **client credentials** grant, with certificate-bound tokens (mTLS) or DPoP if you need the same proof of possession. Same idea, JSON instead of XML.

## The seam that made two providers possible

Supporting OIDC and SAML in one application worked because neither leaks past login. Each provider is a small assembly that registers itself through a self-configuration hook (the OIDC one stays off unless its configuration has a client id), and implements one interface:

```csharp
public interface IUserContextTranslator
{
    IUserContext CreateUserContext(ClaimsPrincipal principal);
}
```

The SAML translator decodes the privilege attribute; the OIDC translator reads claims. Both produce the same user context (user id, name, organisations and scopes), and from there one code path creates the session, records the login and checks privileges. The rest of the application has no idea which protocol was used.

## Lessons that apply to all four

- **Validate everything, every time**: signature, issuer, audience, lifetime and, for SAML, `InResponseTo`. Libraries do this when configured, so read what your configuration turns off.
- **Don't log tokens or assertions.** They contain personal data, and a bearer token in a log is a credential until it expires. Log the token's id and subject at most. (One codebase I worked on logged whole SAML responses at Info level, to debug an integration. It's an easy habit to fall into.)
- **Watch cookie settings.** `SameSite=None` is needed when the IdP posts back cross-site, and browsers reject such cookies unless they're also `Secure`. A policy of "secure only if the request was HTTPS" works in production and breaks on a developer's HTTP port.
- **Plan certificate and key rollover** before the first expiry, with metadata or JWKS that publish the next key ahead of time.
- **Choose by who's on each side, not by format.** Users of a modern web or mobile app: OIDC with authorization code and PKCE. A government or enterprise federation that speaks SAML: SAML, through a well-tested library. Systems calling systems: client credentials, with proof of possession if the data is sensitive.
