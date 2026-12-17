# Spec: Paperclip peer operations

## ADDED Requirements

### Requirement: Reachable and observable deployment boundary
Any peer route used by the adapter SHALL be explicitly configured and reachable from the Paperclip execution host, with a documented restart and health-check procedure; temporary forwards and ad hoc processes are not represented as durable.

#### Scenario: Endpoint and card endpoint differ
- **WHEN** a trusted transport proxy exposes the callable A2A endpoint separately from the peer-published Agent Card address
- **THEN** the configured `endpoint` and `cardEndpoint` are validated and included in the approval fingerprint

#### Scenario: Restart occurs
- **WHEN** the host, container or tunnel restarts
- **THEN** the operator can verify whether the peer route and its listener recover; an unverified route is reported as such, not assumed healthy

### Requirement: Evidence-bound compatibility claims
Claims of compatibility SHALL cite the exact adapter commit, peer version and observed real flow or error; mock tests and a single live success SHALL be labelled with their limits.

#### Scenario: Reporting a release
- **WHEN** a change is published to the private repository
- **THEN** the report names the commit SHA, tests and review actually performed, and explicitly lists live checks not performed
