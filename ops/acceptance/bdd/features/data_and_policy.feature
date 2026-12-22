# SPDX-License-Identifier: Apache-2.0
Feature: One policy decides on data

  @gate @FR-DL-011 @TC-GOV-001
  Scenario: Tables, columns and rows by role in Trino
    Given the recorded results of "lake"
    Then 2 or more checks "every column, prices and costs included" passed
    And 2 or more checks "only the columns of the role" passed
    And 2 or more checks "(only the first half of 2026|only since October)" passed
    And 5 or more checks "refused" passed

  @gate @FR-DL-011 @TC-GOV-001
  Scenario: The gateway gives each role its data
    Given the recorded results of "gov"
    Then 1 or more checks "only the 4 columns of the role" passed
    And 1 or more checks "all 6 columns" passed
    And 1 or more checks "without a credential: refused" passed

  @gate @FR-DL-011 @TC-GOV-001
  Scenario: Bad tokens show no data
    Given the recorded results of "tokens"
    Then 3 or more checks "a genuine token, expired: refused" passed
    And 3 or more checks "no token: refused, no data shown" passed
    And 6 or more checks "(signature changed|another key).*refused, no data shown" passed

  @FR-DL-011 @TC-GOV-001
  Scenario: Purpose, organisation and one person's reports
    Given the recorded results of "rights"
    Then 2 or more checks "only purpose is maintenance: refused" passed
    And 1 or more checks "not shared: refused" passed
    And 1 or more checks "does not show it to another person" passed

  @gate @FR-DL-011 @TC-GOV-001
  Scenario: Decisions about data name the claims of the credential
    Given the recorded results of "events"
    Then 1 or more checks "decisions of Trino name the role and the organisation" passed
    And 1 or more checks "decisions of Trino name the purpose too" passed
    And 1 or more checks "decisions of the lakehouse rules name" passed
    And 1 or more checks "each request the gateway let through" passed

  @FR-IAM-009 @TC-AI-003
  Scenario: Purpose and number of prompts
    Given the recorded results of "prompts"
    Then 5 or more checks "policy bundle" passed
    And 1 or more checks "requests in a minute by one person: refused" passed

  @FR-IAM-009 @TC-AI-003
  Scenario: One policy engine and one bundle
    Given the recorded results of "config"
    Then 4 or more checks "(asks? the same|policy engine of the guard)" passed
    And 1 or more checks "one bundle holds the rules" passed

  @FR-IAM-010 @TC-AUD-001
  Scenario: Every step leaves an event with a correlation ID
    Given the recorded results of "events"
    Then 5 or more checks "each with a correlation ID" passed
    And 2 or more checks "share one ID" passed

  @FR-IAM-003 @TC-ORC-001
  Scenario: The installation repeats without a question and changes nothing
    Given the recorded results of "idempotent"
    Then 2 or more checks "ends well, without a question" passed
    And 1 or more checks "the second run changes nothing" passed

  @FR-IAM-004 @TC-SCH-001
  Scenario: The three credential types are published
    Given the recorded results of "sch"
    Then 3 or more checks "in the public issuer metadata" passed
    And 3 or more checks "its type page answers" passed
