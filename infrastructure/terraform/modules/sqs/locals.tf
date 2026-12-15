locals {
  module = "sqs"

  # Compound Scope Identifier
  csi = replace(
    format(
      "%s-%s-%s-%s",
      var.project,
      var.environment,
      var.component,
      var.name
    ),
    "_",
    "",
  )

  default_tags = merge(
    var.default_tags,
    {
      Module = local.module
      Name   = local.csi
    },
  )

  queue_oldest_message_alarm_threshold = (
    var.queue_oldest_message_alarm_config.threshold != null
    ? var.queue_oldest_message_alarm_config.threshold
    : var.visibility_timeout_seconds * var.max_receive_count * 2
  )
}
