// Generated from ci-contract.mts; edit the TypeScript source.
import { isCompilerFamily } from "../../../toolchains/compiler-catalog.mjs";
const compilerCompatibilityRoles = ["test", "sanitizers", "lto"];
function targetPhases(target) {
  const kind = target.kind;
  if (target.kind === "native")
    return [
      "native-install",
      "native-check",
      ...target.integration ? ["integration"] : [],
      ...target.release ? ["release"] : []
    ];
  if (target.kind === "environment") return ["environment"];
  if (kind !== "compatibility") throw new Error(`Unknown CI target kind: ${kind}`);
  if (isCompilerFamily(target.runtime)) return ["compiler-install", "compiler"];
  if (target.runtime === "python") return ["python"];
  if (["node", "go", "rust", "java", "ruby", "php"].includes(target.runtime)) return ["compatibility"];
  throw new Error(`Unknown compatibility runtime: ${target.runtime}`);
}
function targetEnvironment(target) {
  return {
    WORKBENCH_CI_TARGET: target.id,
    WORKBENCH_CI_COVERAGE_TARGET: [target.os, target.architecture, target.environment].join("-"),
    CHECK_ROOTS: JSON.stringify([target.path]),
    ...target.kind === "native" && target.toolchain ? { CHECK_TOOLCHAIN: target.toolchain } : {},
    ...target.kind === "environment" ? { CHECK_ENVIRONMENT: target.environment } : {},
    ...target.kind === "compatibility" ? {
      RUNTIME: target.runtime,
      RUNTIME_VERSION: target.version,
      COMPILER: target.runtime,
      COMPILER_VERSION: target.version,
      CHECK_ROLES: JSON.stringify(target.roles),
      PYTHON_VERSION: target.version
    } : {}
  };
}
import { records, string, strings } from "../../../runtime/values.mjs";
function readCITargets(value) {
  const seen = /* @__PURE__ */ new Set();
  return records(value, "Invalid CI targets").map((entry) => {
    const id = string(entry.id, "Missing CI target ID");
    if (!id.trim() || seen.has(id)) throw new Error("Invalid CI target ID");
    seen.add(id);
    const context = "Invalid CI target";
    const kind = string(entry.kind, context);
    if (typeof entry.release !== "boolean") throw new Error(context);
    if (entry.integration !== void 0 && typeof entry.integration !== "boolean") throw new Error(context);
    if (entry.integration !== void 0 && kind !== "native") throw new Error(context);
    let selection;
    if (kind === "native")
      selection = {
        kind,
        release: entry.release,
        ...entry.integration === void 0 ? {} : { integration: entry.integration },
        ...entry.toolchain === void 0 ? {} : { toolchain: string(entry.toolchain, context) }
      };
    else if (kind === "environment" && !entry.release) selection = { kind, release: false };
    else if (kind === "compatibility" && !entry.release) {
      const runtime = string(entry.runtime, context);
      if (runtime !== "node" && runtime !== "python" && runtime !== "go" && runtime !== "rust" && runtime !== "java" && runtime !== "ruby" && runtime !== "php" && !isCompilerFamily(runtime))
        throw new Error(context);
      selection = {
        kind,
        release: false,
        runtime,
        version: string(entry.version, context),
        roles: strings(entry.roles, context)
      };
    } else throw new Error(context);
    const phases = targetPhases(selection);
    if (JSON.stringify(entry.phases) !== JSON.stringify(phases)) throw new Error("Invalid CI target phases");
    return {
      ...selection,
      id: string(entry.id, context),
      path: string(entry.path, context),
      os: string(entry.os, context),
      architecture: string(entry.architecture, context),
      environment: string(entry.environment, context),
      phases,
      checks: records(entry.checks, context).map((check) => {
        const network = check.ciNetwork;
        if (network !== void 0 && network !== "offline" && network !== "online") throw new Error(context);
        return {
          name: string(check.name, context),
          role: string(check.role, context),
          command: strings(check.command, context),
          source: check.source === void 0 ? void 0 : string(check.source, context),
          ...network === void 0 ? {} : { ciNetwork: network }
        };
      })
    };
  });
}
export {
  compilerCompatibilityRoles,
  readCITargets,
  targetEnvironment,
  targetPhases
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWNvbnRyYWN0Lm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBpc0NvbXBpbGVyRmFtaWx5LCB0eXBlIENvbXBpbGVyRmFtaWx5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY29tcGlsZXItY2F0YWxvZy5tanNcIjtcbmV4cG9ydCB0eXBlIENvbXBpbGVyUnVudGltZSA9IENvbXBpbGVyRmFtaWx5O1xuZXhwb3J0IHR5cGUgU3RhbmRhbG9uZVJ1bnRpbWUgPSBcIm5vZGVcIiB8IFwiZ29cIiB8IFwicnVzdFwiIHwgXCJweXRob25cIiB8IFwiamF2YVwiIHwgXCJydWJ5XCIgfCBcInBocFwiO1xuZXhwb3J0IHR5cGUgQ29tcGF0aWJpbGl0eVJ1bnRpbWUgPSBDb21waWxlclJ1bnRpbWUgfCBTdGFuZGFsb25lUnVudGltZTtcbmV4cG9ydCB0eXBlIENJUGhhc2UgPVxuICB8IFwibmF0aXZlLWluc3RhbGxcIlxuICB8IFwibmF0aXZlLWNoZWNrXCJcbiAgfCBcInJlbGVhc2VcIlxuICB8IFwiaW50ZWdyYXRpb25cIlxuICB8IFwiY29tcGlsZXItaW5zdGFsbFwiXG4gIHwgXCJjb21waWxlclwiXG4gIHwgXCJweXRob25cIlxuICB8IFwiY29tcGF0aWJpbGl0eVwiXG4gIHwgXCJlbnZpcm9ubWVudFwiO1xuaW50ZXJmYWNlIE5vUnVudGltZSB7XG4gIHJ1bnRpbWU/OiBuZXZlcjtcbiAgdmVyc2lvbj86IG5ldmVyO1xuICByb2xlcz86IG5ldmVyO1xufVxuZXhwb3J0IHR5cGUgVGFyZ2V0U2VsZWN0aW9uID1cbiAgfCAoeyBraW5kOiBcIm5hdGl2ZVwiOyByZWxlYXNlOiBib29sZWFuOyBpbnRlZ3JhdGlvbj86IGJvb2xlYW47IHRvb2xjaGFpbj86IHN0cmluZyB9ICYgTm9SdW50aW1lKVxuICB8ICh7IGtpbmQ6IFwiZW52aXJvbm1lbnRcIjsgcmVsZWFzZTogZmFsc2UgfSAmIE5vUnVudGltZSlcbiAgfCB7IGtpbmQ6IFwiY29tcGF0aWJpbGl0eVwiOyBydW50aW1lOiBDb21waWxlclJ1bnRpbWU7IHZlcnNpb246IHN0cmluZzsgcm9sZXM6IHN0cmluZ1tdOyByZWxlYXNlOiBmYWxzZSB9XG4gIHwgeyBraW5kOiBcImNvbXBhdGliaWxpdHlcIjsgcnVudGltZTogU3RhbmRhbG9uZVJ1bnRpbWU7IHZlcnNpb246IHN0cmluZzsgcm9sZXM6IHN0cmluZ1tdOyByZWxlYXNlOiBmYWxzZSB9O1xuZXhwb3J0IGNvbnN0IGNvbXBpbGVyQ29tcGF0aWJpbGl0eVJvbGVzOiBzdHJpbmdbXSA9IFtcInRlc3RcIiwgXCJzYW5pdGl6ZXJzXCIsIFwibHRvXCJdO1xuXG4vKiogVGhlc2UgcGhhc2VzIGFyZSBhbHNvIHRoZSBpbnN0YWxsYXRpb24vY2FjaGUgYm91bmRhcmllcyB1c2VkIGJ5IGhvc3RlZCBDSS4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0YXJnZXRQaGFzZXModGFyZ2V0OiBUYXJnZXRTZWxlY3Rpb24pOiBDSVBoYXNlW10ge1xuICBjb25zdCBraW5kOiBzdHJpbmcgPSB0YXJnZXQua2luZDtcbiAgaWYgKHRhcmdldC5raW5kID09PSBcIm5hdGl2ZVwiKVxuICAgIHJldHVybiBbXG4gICAgICBcIm5hdGl2ZS1pbnN0YWxsXCIsXG4gICAgICBcIm5hdGl2ZS1jaGVja1wiLFxuICAgICAgLi4uKHRhcmdldC5pbnRlZ3JhdGlvbiA/IFtcImludGVncmF0aW9uXCIgYXMgY29uc3RdIDogW10pLFxuICAgICAgLi4uKHRhcmdldC5yZWxlYXNlID8gW1wicmVsZWFzZVwiIGFzIGNvbnN0XSA6IFtdKSxcbiAgICBdO1xuICBpZiAodGFyZ2V0LmtpbmQgPT09IFwiZW52aXJvbm1lbnRcIikgcmV0dXJuIFtcImVudmlyb25tZW50XCJdO1xuICBpZiAoa2luZCAhPT0gXCJjb21wYXRpYmlsaXR5XCIpIHRocm93IG5ldyBFcnJvcihgVW5rbm93biBDSSB0YXJnZXQga2luZDogJHtraW5kfWApO1xuICBpZiAoaXNDb21waWxlckZhbWlseSh0YXJnZXQucnVudGltZSkpIHJldHVybiBbXCJjb21waWxlci1pbnN0YWxsXCIsIFwiY29tcGlsZXJcIl07XG4gIGlmICh0YXJnZXQucnVudGltZSA9PT0gXCJweXRob25cIikgcmV0dXJuIFtcInB5dGhvblwiXTtcbiAgaWYgKFtcIm5vZGVcIiwgXCJnb1wiLCBcInJ1c3RcIiwgXCJqYXZhXCIsIFwicnVieVwiLCBcInBocFwiXS5pbmNsdWRlcyh0YXJnZXQucnVudGltZSkpIHJldHVybiBbXCJjb21wYXRpYmlsaXR5XCJdO1xuICB0aHJvdyBuZXcgRXJyb3IoYFVua25vd24gY29tcGF0aWJpbGl0eSBydW50aW1lOiAke3RhcmdldC5ydW50aW1lfWApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gdGFyZ2V0RW52aXJvbm1lbnQoXG4gIHRhcmdldDogVGFyZ2V0U2VsZWN0aW9uICYgeyBpZDogc3RyaW5nOyBwYXRoOiBzdHJpbmc7IGVudmlyb25tZW50OiBzdHJpbmc7IG9zOiBzdHJpbmc7IGFyY2hpdGVjdHVyZTogc3RyaW5nIH0sXG4pOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+IHtcbiAgcmV0dXJuIHtcbiAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUOiB0YXJnZXQuaWQsXG4gICAgV09SS0JFTkNIX0NJX0NPVkVSQUdFX1RBUkdFVDogW3RhcmdldC5vcywgdGFyZ2V0LmFyY2hpdGVjdHVyZSwgdGFyZ2V0LmVudmlyb25tZW50XS5qb2luKFwiLVwiKSxcbiAgICBDSEVDS19ST09UUzogSlNPTi5zdHJpbmdpZnkoW3RhcmdldC5wYXRoXSksXG4gICAgLi4uKHRhcmdldC5raW5kID09PSBcIm5hdGl2ZVwiICYmIHRhcmdldC50b29sY2hhaW4gPyB7IENIRUNLX1RPT0xDSEFJTjogdGFyZ2V0LnRvb2xjaGFpbiB9IDoge30pLFxuICAgIC4uLih0YXJnZXQua2luZCA9PT0gXCJlbnZpcm9ubWVudFwiID8geyBDSEVDS19FTlZJUk9OTUVOVDogdGFyZ2V0LmVudmlyb25tZW50IH0gOiB7fSksXG4gICAgLi4uKHRhcmdldC5raW5kID09PSBcImNvbXBhdGliaWxpdHlcIlxuICAgICAgPyB7XG4gICAgICAgICAgUlVOVElNRTogdGFyZ2V0LnJ1bnRpbWUsXG4gICAgICAgICAgUlVOVElNRV9WRVJTSU9OOiB0YXJnZXQudmVyc2lvbixcbiAgICAgICAgICBDT01QSUxFUjogdGFyZ2V0LnJ1bnRpbWUsXG4gICAgICAgICAgQ09NUElMRVJfVkVSU0lPTjogdGFyZ2V0LnZlcnNpb24sXG4gICAgICAgICAgQ0hFQ0tfUk9MRVM6IEpTT04uc3RyaW5naWZ5KHRhcmdldC5yb2xlcyksXG4gICAgICAgICAgUFlUSE9OX1ZFUlNJT046IHRhcmdldC52ZXJzaW9uLFxuICAgICAgICB9XG4gICAgICA6IHt9KSxcbiAgfTtcbn1cblxuaW1wb3J0IHR5cGUgeyBDSVRhcmdldCB9IGZyb20gXCIuLi9jaS10YXJnZXRzLmpzXCI7XG5pbXBvcnQgeyByZWNvcmRzLCBzdHJpbmcsIHN0cmluZ3MgfSBmcm9tIFwiLi4vLi4vLi4vcnVudGltZS92YWx1ZXMubWpzXCI7XG5cbi8qKiBUaGUgaG9zdGVkIGFuZCBjb250YWluZXIgYWRhcHRlcnMgY29uc3VtZSB0aGUgc2FtZSBjb25maWd1cmVkIHRhcmdldCBjb250cmFjdC4gKi9cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ0lUYXJnZXRzKHZhbHVlOiB1bmtub3duKTogQ0lUYXJnZXRbXSB7XG4gIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgcmV0dXJuIHJlY29yZHModmFsdWUsIFwiSW52YWxpZCBDSSB0YXJnZXRzXCIpLm1hcCgoZW50cnkpID0+IHtcbiAgICBjb25zdCBpZCA9IHN0cmluZyhlbnRyeS5pZCwgXCJNaXNzaW5nIENJIHRhcmdldCBJRFwiKTtcbiAgICBpZiAoIWlkLnRyaW0oKSB8fCBzZWVuLmhhcyhpZCkpIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgQ0kgdGFyZ2V0IElEXCIpO1xuICAgIHNlZW4uYWRkKGlkKTtcbiAgICBjb25zdCBjb250ZXh0ID0gXCJJbnZhbGlkIENJIHRhcmdldFwiO1xuICAgIGNvbnN0IGtpbmQgPSBzdHJpbmcoZW50cnkua2luZCwgY29udGV4dCk7XG4gICAgaWYgKHR5cGVvZiBlbnRyeS5yZWxlYXNlICE9PSBcImJvb2xlYW5cIikgdGhyb3cgbmV3IEVycm9yKGNvbnRleHQpO1xuICAgIGlmIChlbnRyeS5pbnRlZ3JhdGlvbiAhPT0gdW5kZWZpbmVkICYmIHR5cGVvZiBlbnRyeS5pbnRlZ3JhdGlvbiAhPT0gXCJib29sZWFuXCIpIHRocm93IG5ldyBFcnJvcihjb250ZXh0KTtcbiAgICBpZiAoZW50cnkuaW50ZWdyYXRpb24gIT09IHVuZGVmaW5lZCAmJiBraW5kICE9PSBcIm5hdGl2ZVwiKSB0aHJvdyBuZXcgRXJyb3IoY29udGV4dCk7XG4gICAgbGV0IHNlbGVjdGlvbjogVGFyZ2V0U2VsZWN0aW9uO1xuICAgIGlmIChraW5kID09PSBcIm5hdGl2ZVwiKVxuICAgICAgc2VsZWN0aW9uID0ge1xuICAgICAgICBraW5kLFxuICAgICAgICByZWxlYXNlOiBlbnRyeS5yZWxlYXNlLFxuICAgICAgICAuLi4oZW50cnkuaW50ZWdyYXRpb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBpbnRlZ3JhdGlvbjogZW50cnkuaW50ZWdyYXRpb24gfSksXG4gICAgICAgIC4uLihlbnRyeS50b29sY2hhaW4gPT09IHVuZGVmaW5lZCA/IHt9IDogeyB0b29sY2hhaW46IHN0cmluZyhlbnRyeS50b29sY2hhaW4sIGNvbnRleHQpIH0pLFxuICAgICAgfTtcbiAgICBlbHNlIGlmIChraW5kID09PSBcImVudmlyb25tZW50XCIgJiYgIWVudHJ5LnJlbGVhc2UpIHNlbGVjdGlvbiA9IHsga2luZCwgcmVsZWFzZTogZmFsc2UgfTtcbiAgICBlbHNlIGlmIChraW5kID09PSBcImNvbXBhdGliaWxpdHlcIiAmJiAhZW50cnkucmVsZWFzZSkge1xuICAgICAgY29uc3QgcnVudGltZSA9IHN0cmluZyhlbnRyeS5ydW50aW1lLCBjb250ZXh0KTtcbiAgICAgIGlmIChcbiAgICAgICAgcnVudGltZSAhPT0gXCJub2RlXCIgJiZcbiAgICAgICAgcnVudGltZSAhPT0gXCJweXRob25cIiAmJlxuICAgICAgICBydW50aW1lICE9PSBcImdvXCIgJiZcbiAgICAgICAgcnVudGltZSAhPT0gXCJydXN0XCIgJiZcbiAgICAgICAgcnVudGltZSAhPT0gXCJqYXZhXCIgJiZcbiAgICAgICAgcnVudGltZSAhPT0gXCJydWJ5XCIgJiZcbiAgICAgICAgcnVudGltZSAhPT0gXCJwaHBcIiAmJlxuICAgICAgICAhaXNDb21waWxlckZhbWlseShydW50aW1lKVxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoY29udGV4dCk7XG4gICAgICBzZWxlY3Rpb24gPSB7XG4gICAgICAgIGtpbmQsXG4gICAgICAgIHJlbGVhc2U6IGZhbHNlLFxuICAgICAgICBydW50aW1lLFxuICAgICAgICB2ZXJzaW9uOiBzdHJpbmcoZW50cnkudmVyc2lvbiwgY29udGV4dCksXG4gICAgICAgIHJvbGVzOiBzdHJpbmdzKGVudHJ5LnJvbGVzLCBjb250ZXh0KSxcbiAgICAgIH07XG4gICAgfSBlbHNlIHRocm93IG5ldyBFcnJvcihjb250ZXh0KTtcbiAgICBjb25zdCBwaGFzZXMgPSB0YXJnZXRQaGFzZXMoc2VsZWN0aW9uKTtcbiAgICBpZiAoSlNPTi5zdHJpbmdpZnkoZW50cnkucGhhc2VzKSAhPT0gSlNPTi5zdHJpbmdpZnkocGhhc2VzKSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBDSSB0YXJnZXQgcGhhc2VzXCIpO1xuICAgIHJldHVybiB7XG4gICAgICAuLi5zZWxlY3Rpb24sXG4gICAgICBpZDogc3RyaW5nKGVudHJ5LmlkLCBjb250ZXh0KSxcbiAgICAgIHBhdGg6IHN0cmluZyhlbnRyeS5wYXRoLCBjb250ZXh0KSxcbiAgICAgIG9zOiBzdHJpbmcoZW50cnkub3MsIGNvbnRleHQpLFxuICAgICAgYXJjaGl0ZWN0dXJlOiBzdHJpbmcoZW50cnkuYXJjaGl0ZWN0dXJlLCBjb250ZXh0KSxcbiAgICAgIGVudmlyb25tZW50OiBzdHJpbmcoZW50cnkuZW52aXJvbm1lbnQsIGNvbnRleHQpLFxuICAgICAgcGhhc2VzLFxuICAgICAgY2hlY2tzOiByZWNvcmRzKGVudHJ5LmNoZWNrcywgY29udGV4dCkubWFwKChjaGVjaykgPT4ge1xuICAgICAgICBjb25zdCBuZXR3b3JrID0gY2hlY2suY2lOZXR3b3JrO1xuICAgICAgICBpZiAobmV0d29yayAhPT0gdW5kZWZpbmVkICYmIG5ldHdvcmsgIT09IFwib2ZmbGluZVwiICYmIG5ldHdvcmsgIT09IFwib25saW5lXCIpIHRocm93IG5ldyBFcnJvcihjb250ZXh0KTtcbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICBuYW1lOiBzdHJpbmcoY2hlY2submFtZSwgY29udGV4dCksXG4gICAgICAgICAgcm9sZTogc3RyaW5nKGNoZWNrLnJvbGUsIGNvbnRleHQpLFxuICAgICAgICAgIGNvbW1hbmQ6IHN0cmluZ3MoY2hlY2suY29tbWFuZCwgY29udGV4dCksXG4gICAgICAgICAgc291cmNlOiBjaGVjay5zb3VyY2UgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IHN0cmluZyhjaGVjay5zb3VyY2UsIGNvbnRleHQpLFxuICAgICAgICAgIC4uLihuZXR3b3JrID09PSB1bmRlZmluZWQgPyB7fSA6IHsgY2lOZXR3b3JrOiBuZXR3b3JrIH0pLFxuICAgICAgICB9O1xuICAgICAgfSksXG4gICAgfTtcbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLHdCQUE2QztBQXdCL0MsTUFBTSw2QkFBdUMsQ0FBQyxRQUFRLGNBQWMsS0FBSztBQUd6RSxTQUFTLGFBQWEsUUFBb0M7QUFDL0QsUUFBTSxPQUFlLE9BQU87QUFDNUIsTUFBSSxPQUFPLFNBQVM7QUFDbEIsV0FBTztBQUFBLE1BQ0w7QUFBQSxNQUNBO0FBQUEsTUFDQSxHQUFJLE9BQU8sY0FBYyxDQUFDLGFBQXNCLElBQUksQ0FBQztBQUFBLE1BQ3JELEdBQUksT0FBTyxVQUFVLENBQUMsU0FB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
