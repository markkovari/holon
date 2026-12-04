///|
pub fn handle(
  request : @types.IncomingRequest,
  response_out : @types.ResponseOutparam,
) -> Unit {
  @app.handle_request(request, response_out)
}
