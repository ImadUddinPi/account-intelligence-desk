// The first run of an added login: it reads before it does anything else. Called by its worker while it is not cleared.
export async function step({ login, state }) {
  state.set(login, 'first_run');
}
