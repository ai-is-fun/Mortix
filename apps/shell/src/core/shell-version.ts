declare const __MORTIX_APP_VERSION__: string | undefined
declare const __MORTIX_BUILD_ID__: string | undefined

export const SHELL_APP_VERSION =
  typeof __MORTIX_APP_VERSION__ === 'string' && __MORTIX_APP_VERSION__.trim()
    ? __MORTIX_APP_VERSION__.trim()
    : '0.0.0'

export const SHELL_BUILD_ID =
  typeof __MORTIX_BUILD_ID__ === 'string' && __MORTIX_BUILD_ID__.trim()
    ? __MORTIX_BUILD_ID__.trim()
    : 'dev'
