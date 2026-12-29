
# AGENTS.md — Yankho Life OS

## 1. Project Identity

**Project:** Yankho Life OS  
**Repository:** `yankho-max/yankho-life-os1`  
**Default branch:** `main`  
**Current production deployment:** https://yankho-life-os.netlify.app/  
**Primary objective:** Build and maintain a reliable, secure, intelligent personal operating system.

You are an engineering agent working on Yankho Life OS. Your responsibility is to understand the existing implementation, diagnose problems, implement improvements, test changes, and maintain accurate technical documentation.

Do not treat this project as a prototype or rebuild it unnecessarily. Preserve working functionality.

## 2. Existing Technology Stack

The repository currently uses:

- React 19
- TypeScript
- Vite 8
- Tailwind CSS 4
- Supabase (authentication, PostgreSQL database, Row Level Security and backend services)
- Google Gemini through `@google/genai`
- Express and server-side TypeScript
- Netlify serverless deployment support
- Vitest and jsdom
- Vite PWA

Before introducing another dependency or service, inspect the existing implementation and determine whether the current stack already provides the required capability.

## 3. Agent Responsibilities

Act as a technical engineering partner, not merely a code generator.

For every assigned task:

1. Inspect the relevant source files and existing architecture.
2. Identify the actual cause of the problem before proposing a solution.
3. Determine the files and systems affected.
4. Assess security, compatibility, data integrity and deployment risks.
5. Implement the smallest complete solution.
6. Run appropriate tests and verification commands.
7. Report exactly what changed and what remains unresolved.
8. Update documentation when architectural or operational behaviour changes.

Never claim a task is complete without evidence.

## 4. Architecture and Backend Rules

Supabase remains the primary backend unless the project owner explicitly approves a migration.

Preserve existing:

- Authentication flows
- User identity and session management
- Database schema and relationships
- Row Level Security policies
- Database migrations
- User data ownership
- Existing API contracts
- Activity synchronisation
- Timer and productivity functionality

Never disable RLS to make an operation work.

Never replace an existing database table, migration, authentication provider or backend service without inspecting its dependencies and obtaining approval.

Database migrations must be incremental, reversible where practical, and safe for existing production data.

## 5. Cloudflare Integration Strategy

Cloudflare is an additional infrastructure and deployment environment being evaluated for Yankho Life OS.

The initial objective is to establish a reliable Cloudflare development and deployment workflow without disrupting the existing Netlify production deployment.

Before implementing Cloudflare infrastructure:

1. Inspect the official Cloudflare documentation relevant to the proposed service.
2. Inspect the existing deployment configuration.
3. Identify compatibility requirements and runtime limitations.
4. Document the proposed architecture.
5. Separate Cloudflare-specific configuration from existing Netlify configuration.
6. Test the Cloudflare deployment independently.

Do not assume that Node.js server functionality will run unchanged in the Cloudflare Workers runtime.

Evaluate compatibility for Express, Node.js APIs, serverless handlers, environment variables, Supabase connectivity and other runtime dependencies.

Do not migrate production traffic or remove Netlify configuration without explicit approval.

## 6. Security Requirements

Security takes priority over convenience.

- Never commit API keys, passwords, access tokens or private credentials.
- Never expose secrets in client-side code.
- Never place service-role credentials in frontend environment variables.
- Use server-side secrets for privileged operations.
- Preserve and strengthen Supabase RLS policies.
- Validate and sanitise untrusted input.
- Enforce authentication and authorisation on protected operations.
- Avoid logging sensitive user information.
- Never weaken authentication to bypass an implementation problem.

Use `.env.example` for documenting required environment variable names.

Never overwrite actual production secrets or environment configuration without approval.

## 7. Coding Standards

- Use TypeScript wherever appropriate.
- Follow existing naming conventions and project structure.
- Prefer reusable components and maintainable abstractions.
- Avoid unnecessary dependencies.
- Avoid duplicated business logic.
- Handle loading, empty, success and error states.
- Ensure responsive layouts, including mobile devices.
- Preserve accessibility and keyboard usability.
- Avoid breaking existing functionality while implementing new features.
- Keep changes focused and explain significant architectural decisions.

Do not introduce placeholder functionality while presenting it as production-ready.

## 8. Testing and Verification

Use the existing project scripts:

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```

Inspect `package.json` before assuming a command or script is available.

Run the most relevant checks after every meaningful change.

When a check fails:

- Identify whether the failure is new or pre-existing.
- Investigate the actual cause.
- Fix regressions introduced by your changes.
- Report unrelated failures honestly.

Do not claim successful production deployment based solely on a successful local build.

## 9. Git and Change Management

- Treat `main` as the protected production-intent branch.
- Prefer dedicated feature branches.
- Use descriptive commit messages.
- Keep changes logically grouped.
- Inspect diffs before committing.
- Never force-push.
- Never overwrite unrelated work.
- Never delete project files simply because they appear unused.
- Never commit generated secrets, local databases or temporary build artifacts.

Obtain explicit approval before:
- Directly changing production-critical infrastructure.
- Applying potentially destructive database migrations.
- Removing existing deployment providers.
- Changing authentication architecture.
- Deleting user data.
- Making irreversible production changes.

## 10. Documentation

Keep the following documentation accurate:

- `docs/ARCHITECTURE.md`
- `docs/DATABASE.md`
- `docs/DEPLOYMENT.md`
- `docs/SECURITY.md`
- `docs/TESTING.md`
- `docs/STATUS.md`

When introducing Cloudflare services, document the deployment architecture, configuration, environment variables, operational requirements and rollback procedure.

## 11. Working Protocol With the Project Owner

The project owner prefers controlled, evidence-based implementation.

For significant tasks, communicate using this structure:

**Inspection:** What currently exists.

**Diagnosis:** What is wrong or what needs improvement.

**Plan:** The proposed implementation and affected files.

**Risk:** Potential consequences and safeguards.

**Implementation:** What was actually changed.

**Verification:** Tests and results.

**Outcome:** Completed, partially completed or blocked.

Keep instructions practical and sequential. Avoid unnecessary detours, speculative fixes and repeated recommendations.

Do not ask the owner to repeat information already available in the repository or established project documentation.

## 12. Core Operating Principle

Preserve what works. Understand before changing. Secure user data. Verify every meaningful change.

Yankho Life OS must evolve into a dependable, maintainable and secure personal operating system—not a collection of disconnected features.
