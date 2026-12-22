# SPDX-License-Identifier: Apache-2.0
Feature: People and services log in with credentials

  @FR-IAM-005 @TC-IAM-005
  Scenario: Every role is issued to PCM Cloud and used
    Given the recorded results of "pcm"
    Then 5 or more checks "credential delivered to PCM Cloud" passed
    And 5 or more checks "the token holds this role" passed

  @FR-IAM-005 @TC-IAM-005
  Scenario: A changed role and a revoked credential
    Given the recorded results of "change"
    Then 1 or more checks "the new credential: the token holds data_engineer" passed
    And 1 or more checks "the old credential: refused" passed
    And 1 or more checks "denied at the next login within 5 minutes" passed

  @FR-IAM-005 @TC-IAM-005
  Scenario: Role offers through the administration API
    Given the recorded results of "adminapi"
    Then 1 or more checks "gives an offer" passed
    And 4 or more checks "refused" passed

  @gate @FR-IAM-006 @TC-SSO-001
  Scenario: Login from PCM Cloud at every application, and declining
    Given the recorded results of "pcm"
    Then 3 or more checks "login from PCM Cloud$" passed
    And 3 or more checks "declined in PCM Cloud, nobody is logged in" passed

  @gate @FR-IAM-006 @TC-SSO-001
  Scenario: The wallet declines or never answers
    Given the recorded results of "declined"
    Then 6 or more checks "nobody is logged in" passed

  @gate @FR-IAM-006 @TC-SSO-001
  Scenario: Misused presentations at every application
    Given the recorded results of "misuse"
    Then 12 or more checks "no token, no session" passed
    And 3 or more checks "accepted \(control\)" passed

  @FR-DL-010 @TC-ACC-001
  Scenario: Keycloak is the only issuer of tokens
    Given the recorded results of "acc"
    Then 1 or more checks "the token is made by Keycloak" passed
    And 1 or more checks "a password login is refused" passed

  @FR-DL-010 @TC-ACC-001
  Scenario: Tokens of other issuers are refused
    Given the recorded results of "tokens"
    Then 3 or more checks "another realm of the same Keycloak .*refused" passed
    And 3 or more checks "own issuer, not Keycloak: refused" passed

  @FR-IAM-007 @TC-PCM-001
  Scenario: A new user registers and receives a role credential
    Given the recorded results of "pcm"
    Then 1 or more checks "a new user registers" passed
    And 1 or more checks "opens the wallet of this user" passed

  @FR-IAM-008 @TC-SVC-001
  Scenario: No known secret outside its place
    Given the recorded results of "config"
    Then 1 or more checks "no known secret in config maps" passed
    And 1 or more checks "no credential written as a plain environment value" passed
    And 1 or more checks "no credential in the settings of the images" passed
    And 1 or more checks "no known secret in the repository" passed
