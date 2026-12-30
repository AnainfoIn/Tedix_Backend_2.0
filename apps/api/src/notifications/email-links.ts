/** The pages of the app that emails open. Never with a token: whoever gets the email must still sign in. */
export function appPages(webUrl: string) {
  return { home: webUrl, prizes: `${webUrl}/profile`, subscription: `${webUrl}/profile/subscription` };
}
