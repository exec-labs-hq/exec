//! `execctl` is the tiny, worker-scoped command client for execd.

mod client;
mod commands;
mod delegation_crypto;
mod file_transport;
mod identity;

fn main() {
    match run() {
        Ok(output) => println!("{output}"),
        Err(error) => {
            eprintln!("execctl: {error}");
            std::process::exit(2);
        }
    }
}

fn run() -> Result<String, String> {
    let command = commands::parse(std::env::args().skip(1))?;
    let identity = identity::DelegatedIdentity::from_environment()?;
    client::execute(&identity, command)
}
