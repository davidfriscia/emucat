# Target architecture (WS02–WS09)

**Approved design.** One catalog, one application, two execution models. Runtime origin is a static distribution boundary, not a second application or a service. Browser persistence is an API module and filesystem root, not a native `ArchiveRepository` provider. The browser path is owner-only at first; its repository holds one current server master per machine disk or personal medium, with historical recovery through backup/restore.

```mermaid
flowchart LR
  Owner["Owner / administrator"] --> App["EmuCat"]
  Visitor["Catalog visitor"] --> App
  Local["Owner-supplied assets"] -->|Manual import| App
  Fork["Pinned PCjs source"] -->|Verified build| App
  App -->|Native operations| Agent["Windows Agent"]
  Agent <-->|Native archive bytes| Repo["Native SFTP repository"]
```

```mermaid
flowchart LR
  subgraph Browser
    UI["EmuCat shell, catalog and Workbench"]
    UI --> RAM["Session working copies"]
    UI -->|Explicit Save Local| OPFS
    UI <-->|"Validated bridge; no credentials"| Runtime["PCjs iframe"]
  end
  UI <-->|"HTTPS API; explicit POST"| API["Existing Fastify"]
  API --> DB["MariaDB"]
  API --> B["Browser media filesystem"]
  API --> S["Shared screenshots"]
  API <-->|Native control| A["Windows Agent"]
  A <--> R["Native SFTP"]
  Static["Versioned runtime vhost"] --> Runtime
```

```mermaid
flowchart TD
  VM["Catalog VM"] --> N["Native branch"]
  VM --> B["Browser branch"]
  N --> Agent["Agent process and native sessions"]
  Agent --> Ver["Native immutable archives / versions"]
  B --> Frame["Cold-booted guest inside tab"]
  Frame --> Stop["Safe Stop: RAM only"]
  Stop --> Save["Optional Save Local / Server / Both"]
  VM --> Gallery["One screenshot gallery"]
```

**Authority boundaries.** The API owns catalog policy, authorization and committed pointers. The app owns startup selection and the only persistence clients. The runtime owns live controller buffers, never identity, destination metadata, credentials or network access to the API. Native operations remain in their existing namespace; browser routes reject native identities. The runtime is not trusted to attest that the client stopped or that a filesystem is consistent; ingest validates structural constraints and permissions independently. There is no server-side browser VM process or guest networking in the first slice.
