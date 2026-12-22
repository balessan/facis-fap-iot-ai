# SPDX-License-Identifier: Apache-2.0
Feature: Security, speed and availability

  @NFR-ICAM-01
  Scenario: TLS 1.3 only
    Given the recorded results of "config"
    Then 1 or more checks "TLS 1.2 refused everywhere" passed

  @NFR-ICAM-01
  Scenario: Secrets come from OpenBao and stay out of the logs
    Given the recorded results of "config"
    Then 1 or more checks "fed by External Secrets" passed
    And 1 or more checks "no known secret in the logs" passed

  @should @NFR-ICAM-02
  Scenario: Fifty presentations at a time
    Given the recorded results of "load"
    Then 1 or more checks "p95 at most 500 ms" passed

  @NFR-ICAM-03
  Scenario: The control plane works while the wallet login does not
    Given the recorded results of "login"
    Then 2 or more checks "really is unavailable" passed
    And 3 or more checks "the control plane answers" passed

  @should @NFR-ICAM-03
  Scenario: Administrators get in without a wallet
    Given the recorded results of "login"
    Then 2 or more checks "administrator .*logs in" passed

  @NFR-ICAM-04
  Scenario: Personal data in a role credential
    Given the recorded results of "personal"
    Then 1 or more checks "holds only name, email, organisation, roles" passed
    And 1 or more checks "only digests in the credential" passed
    And 1 or more checks "presentation holds neither name nor email" passed
