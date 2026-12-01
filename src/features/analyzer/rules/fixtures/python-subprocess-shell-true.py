# Fixture corpus for the shell-flag rule (AN-18 s3). Never imported by the app.
import subprocess


def run_list(args):
    return subprocess.run(args, check=True)  # ok: bugpilot/python/subprocess-shell-true


def run_shell(command):
    return subprocess.run(command, shell=True)  # ruleid: bugpilot/python/subprocess-shell-true


def run_pipeline(command):
    return subprocess.call(command, shell=True, check=False)  # ruleid: bugpilot/python/subprocess-shell-true


def compare(flag):
    return flag == True  # ok: bugpilot/python/subprocess-shell-true


def describe():
    return "subprocess.run(command, shell=True)"  # ok: bugpilot/python/subprocess-shell-true


def document_shell_flag():  # shell=True appears only in this comment  # ok: bugpilot/python/subprocess-shell-true
    return subprocess.check_output(['ls'])
