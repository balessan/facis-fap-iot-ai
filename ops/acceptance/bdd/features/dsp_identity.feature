# SPDX-License-Identifier: Apache-2.0
Feature: Participants prove their identity with a credential

  @FR-IAM-001 @TC-IAM-001
  Scenario: Participants can be resolved and hold a credential with a status entry
    Given the recorded results of "config"
    Then 3 or more checks "resolves in the Universal Resolver" passed
    And 2 or more checks "has an entry in a status list" passed
    And 3 or more checks "no private key part" passed

  @gate @FR-IAM-002 @TC-DCP-001
  Scenario: Valid, expired, missing and misused presentations
    Given the recorded results of "main"
    Then 2 or more checks "valid presentation accepted" passed
    And 2 or more checks "same presentation again refused" passed
    And 1 or more checks "expired presentation refused" passed
    And 1 or more checks "no presentation refused" passed
    And 1 or more checks "another provider refused" passed
    And 1 or more checks "another key refused" passed

  @gate @FR-IAM-002 @TC-DCP-001
  Scenario: A revoked participant credential
    Given the recorded results of "revoked"
    Then 1 or more checks "revoked credential refused" passed

  @gate @FR-IAM-002 @TC-DCP-001
  Scenario: A claim changed on the way
    Given the recorded results of "tampered"
    Then 3 or more checks "(changed|added): refused" passed
    And 1 or more checks "accepted \(control\)" passed

  @gate @FR-IAM-002 @TC-DCP-001
  Scenario: The status list cannot be reached
    Given the recorded results of "status"
    Then 3 or more checks "status list out of reach: .* refused" passed
    And 3 or more checks "audit event gives the reason" passed
    And 1 or more checks "reachable again: accepted" passed

  @FR-IAM-002 @TC-DCP-001
  Scenario: No Identity Hub
    Given the recorded results of "config"
    Then 1 or more checks "no Identity Hub is deployed" passed
