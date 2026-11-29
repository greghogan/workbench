import { projectHubEnvironment } from "../../../src/server/projects/hub-environment.js";
import { startProjectHub } from "../../../src/server/projects/project-hub.js";
import { processCancellation } from "../../../src/core/runtime/owned-child.mjs";

export async function runBrowserFixtureService(distribution: string, demo: boolean): Promise<void> {
  const environment = projectHubEnvironment(process.env);
  for (const name of Object.keys(process.env)) if (!(name in environment)) Reflect.deleteProperty(process.env, name);
  const cancellation = processCancellation();
  try {
    const hub = await startProjectHub(distribution, { port: 0, demo });
    try {
      console.log(`Workbench web UI: ${hub.url}`);
      console.log(`Sign-in username: ${hub.signIn.username}`);
      console.log(`Sign-in password: ${hub.signIn.password}`);
      if (!cancellation.signal.aborted)
        await new Promise<void>((resolve) => {
          cancellation.signal.addEventListener(
            "abort",
            () => {
              resolve();
            },
            { once: true },
          );
        });
    } finally {
      await hub.close();
    }
  } finally {
    cancellation.close();
  }
}
